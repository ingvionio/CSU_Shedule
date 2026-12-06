"""Интеграция с платформой Moodle Института информационных технологий ЧелГУ (eu.iit.csu.ru).

Реализует:
1. Сессионную аутентификацию (получение CSRF-токена Moodle, MoodleSession и sesskey).
2. Извлечение ФИО и числового moodle_id со страницы профиля.
3. Автоматическое определение академической группы студента по курсам через AJAX-шлюз.
4. Продление живой сессии через core_session_touch без сохранения пароля.
5. Dev/Mock-режим при MOODLE_MOCK=True для локальной разработки и тестов без реального аккаунта.
6. Заготовки методов для Фазы 2 (календарь, дедлайны, оценки).
"""

from __future__ import annotations

from collections import Counter
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
import json
import logging
import re
from types import TracebackType
from typing import Any
from urllib.parse import urljoin, urlparse

from bs4 import BeautifulSoup
import httpx
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.models import Group, User
from app.services.groups import MASTER_DIRECTIONS, direction_of, find_group, level_of
from app.services.group_names import (
    COURSE_GROUP_TAG, direction_name, group_key, is_official, normalize_name,
    official_name, parse_group_name, preferred_name,
)

logger = logging.getLogger(__name__)


class _ExcludeMoodleSessionURLs(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
        return "sesskey=" not in record.getMessage()


logging.getLogger("httpx").addFilter(_ExcludeMoodleSessionURLs())

COURSE_DIRECTIONS = {d.upper(): d for d in (*MASTER_DIRECTIONS, "ПрИ", "ПИ", "БИ", "КБ")}
GROUP_SEPARATOR = r"\s*[-–—]?\s*"

USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/126.0.0.0 Safari/537.36"
)


class MoodleError(Exception):
    """Базовая ошибка взаимодействия с Moodle."""

    def __init__(self, message: str, status_code: int = 400) -> None:
        super().__init__(message)
        self.message = message
        self.status_code = status_code


class MoodleAuthError(MoodleError):
    """Неверный логин или пароль, либо сессия завершена."""

    def __init__(self, message: str = "Неверный логин или пароль Moodle") -> None:
        super().__init__(message, status_code=401)


class MoodleGroupError(MoodleError):
    """Не удалось однозначно определить академическую группу."""

    def __init__(
        self,
        message: str = (
            "Не удалось определить академическую группу из профиля и курсов Moodle. "
            "Убедитесь, что вы зачислены на курсы текущего семестра, или обратитесь к методисту."
        ),
    ) -> None:
        super().__init__(message, status_code=422)


@dataclass
class MoodleSessionData:
    moodle_id: str
    moodle_username: str
    full_name: str
    group: Group
    cookies: dict[str, str]
    sesskey: str
    expires_at: datetime
    timeout_seconds: int = 0


def _clean_text(text: str) -> str:
    return re.sub(r"\s+", " ", text).strip()


def normalize_group_key(name: str) -> str:
    """Удаляет пробелы, дефисы и приводит к нижнему регистру для гибкого сравнения."""
    return normalize_name(name)


class MoodleClient:
    """HTTP-клиент для работы с инсталляцией Moodle ЧелГУ."""

    def __init__(self, base_url: str | None = None, timeout: int = 12) -> None:
        self.base_url = (base_url or get_settings().moodle_base_url).rstrip("/")
        origin = httpx.URL(self.base_url)
        if origin.scheme != "https" or not origin.host or origin.userinfo:
            raise MoodleError("Для Moodle нужен настроенный HTTPS-адрес", 502)
        self.origin = (origin.scheme, origin.host, origin.port)
        self.session = httpx.AsyncClient(
            timeout=timeout,
            follow_redirects=True,
            event_hooks={"request": [self._check_origin]},
            headers={
                "User-Agent": USER_AGENT,
                "Accept-Language": "ru-RU,ru;q=0.9,en-US;q=0.8,en;q=0.7",
            },
        )

    async def _check_origin(self, request: httpx.Request) -> None:
        if (request.url.scheme, request.url.host, request.url.port) != self.origin or request.url.userinfo:
            raise MoodleError("Сервер Moodle указал сторонний адрес", 502)

    async def __aenter__(self) -> MoodleClient:
        await self.session.__aenter__()
        return self

    async def __aexit__(
        self, exc_type: type[BaseException] | None, exc: BaseException | None, traceback: TracebackType | None,
    ) -> None:
        await self.session.__aexit__(exc_type, exc, traceback)

    def cookies(self) -> dict[str, str]:
        return {cookie.name: cookie.value for cookie in self.session.cookies.jar if cookie.value is not None}

    async def fetch_logintoken(self) -> str:
        """Извлекает CSRF-токен logintoken со страницы входа /login/index.php."""
        url = f"{self.base_url}/login/index.php"
        try:
            resp = await self.session.get(url)
            resp.raise_for_status()
        except httpx.HTTPError as exc:
            logger.error("Ошибка при запросе страницы входа Moodle (%s)", type(exc).__name__)
            raise MoodleError("Не удалось связаться с сервером Moodle ЧелГУ", 502) from exc

        soup = BeautifulSoup(resp.text, "html.parser")
        token_input = soup.find("input", {"name": "logintoken"})
        if token_input and token_input.get("value"):
            return str(token_input["value"])

        match = re.search(r'name=["\']logintoken["\']\s+value=["\']([^"\']+)["\']', resp.text)
        if match:
            return match.group(1)

        raise MoodleError("Форма входа Moodle изменилась (logintoken не найден)", 502)

    async def execute_login(self, username: str, password: str) -> tuple[str, str]:
        """Выполняет POST-запрос авторизации и возвращает (html_страницы, sesskey)."""
        logintoken = await self.fetch_logintoken()
        login_url = f"{self.base_url}/login/index.php"
        payload = {
            "anchor": "",
            "logintoken": logintoken,
            "username": username,
            "password": password,
        }

        try:
            resp = await self.session.post(login_url, data=payload)
            resp.raise_for_status()
        except httpx.HTTPError as exc:
            logger.error("Ошибка при входе в Moodle (%s)", type(exc).__name__)
            raise MoodleError("Сервер Moodle ЧелГУ временно недоступен", 502) from exc

        # Если нас перенаправило обратно на страницу входа — ошибка логина
        if "/login/index.php" in resp.url.path and "testsession" not in resp.url.params:
            raise MoodleAuthError()

        sesskey = self._extract_sesskey(resp.text)
        return resp.text, sesskey

    def _extract_sesskey(self, html: str) -> str:
        match = re.search(r'"sesskey"\s*:\s*"([^"]+)"', html)
        if match:
            return match.group(1)
        logout_match = re.search(r'logout\.php\?sesskey=([a-zA-Z0-9]+)', html)
        if logout_match:
            return logout_match.group(1)
        return ""

    async def get_profile_info(self) -> tuple[str, str, str, str]:
        """Извлекает ФИО, moodle_id, sesskey и HTML из /user/profile.php."""
        url = f"{self.base_url}/user/profile.php"
        try:
            resp = await self.session.get(url)
            resp.raise_for_status()
        except httpx.HTTPError as exc:
            logger.error("Ошибка при получении профиля Moodle (%s)", type(exc).__name__)
            raise MoodleError("Не удалось загрузить профиль Moodle", 502) from exc

        html = resp.text
        sesskey = self._extract_sesskey(html)
        soup = BeautifulSoup(html, "html.parser")

        # Извлечение moodle_id: из URL страницы после редиректа или из ссылок на странице
        moodle_id = ""
        id_match = re.search(r'[?&]id=(\d+)', str(resp.url))
        if id_match:
            moodle_id = id_match.group(1)
        else:
            profile_link = soup.find("a", href=re.compile(r'/user/profile\.php\?id=(\d+)'))
            if profile_link:
                m = re.search(r'[?&]id=(\d+)', profile_link["href"])
                if m:
                    moodle_id = m.group(1)

        # Извлечение ФИО: карточка Moove, аватар alt, тег title или .usertext
        full_name = ""
        card_h3 = soup.select_one(".card-profile h3")
        if card_h3:
            txt = _clean_text(card_h3.get_text())
            if txt and not any(w in txt.lower() for w in ["кабинет", "профиль", "dashboard"]):
                full_name = txt

        if not full_name:
            card_img = soup.select_one(".card-profile .userpicture img, .card-profile img.userpicture")
            if card_img and card_img.get("alt"):
                alt = _clean_text(card_img["alt"])
                if alt and not any(w in alt.lower() for w in ["картинка", "аватар", "user image", "picture"]):
                    full_name = alt

        if not full_name and soup.title and soup.title.string:
            title_text = _clean_text(soup.title.string)
            m = re.search(r'^([^|:]+?)\s*:\s*(?:публичный профиль|личный профиль|профиль|profile)', title_text, re.IGNORECASE)
            if m:
                full_name = m.group(1).strip()

        if not full_name:
            for sel in [".userbutton .usertext", ".usermenu .usertext", "#user-menu-toggle .usertext"]:
                el = soup.select_one(sel)
                if el:
                    txt = _clean_text(el.get_text())
                    if txt and txt.lower() not in ["вход", "войти", "выход", "выйти", "login", "logout"]:
                        full_name = txt
                        break

        if not full_name:
            raise MoodleError("Не удалось определить ФИО пользователя из профиля Moodle", 502)

        if not moodle_id:
            raise MoodleError("Не удалось определить идентификатор пользователя Moodle", 502)

        return full_name, moodle_id, sesskey, html

    async def call_ajax(self, sesskey: str, method_name: str, args: dict[str, Any]) -> Any:
        """Вызывает внутренний AJAX-метод Moodle (/lib/ajax/service.php)."""
        url = f"{self.base_url}/lib/ajax/service.php?sesskey={sesskey}&info={method_name}"
        payload = [{"index": 0, "methodname": method_name, "args": args}]
        try:
            resp = await self.session.post(url, json=payload)
            resp.raise_for_status()
            data = resp.json()
            if isinstance(data, list) and len(data) > 0:
                item = data[0]
                if not isinstance(item, dict):
                    raise MoodleError("Некорректный ответ AJAX службы Moodle", 502)
                if item.get("error") is True:
                    exception = item.get("exception")
                    if not isinstance(exception, dict):
                        raise MoodleError("Некорректная ошибка AJAX службы Moodle", 502)
                    err = exception.get("message", "Ошибка AJAX службы Moodle")
                    errcode = exception.get("errorcode", "")
                    if errcode == "servicerequireslogin":
                        raise MoodleAuthError("Сеанс Moodle завершён или истёк")
                    raise MoodleError(f"Ошибка службы Moodle: {err}")
                return item.get("data")
            return None
        except (httpx.HTTPError, json.JSONDecodeError):
            logger.warning("Ошибка вызова AJAX метода %s", method_name)
            return None

    async def get_enrolled_courses(self, sesskey: str) -> list[dict[str, Any]]:
        """Получает список зачисленных курсов пользователя через AJAX."""
        if not sesskey:
            return []
        data = await self.call_ajax(
            sesskey,
            "core_course_get_enrolled_courses_by_timeline_classification",
            {"offset": 0, "limit": 50, "classification": "all", "sort": "fullname"},
        )
        if isinstance(data, dict) and "courses" in data:
            return data["courses"]
        return []

    async def get_action_events(self, sesskey: str, time_from: int, time_to: int) -> list[dict[str, Any]]:
        events: list[dict[str, Any]] = []
        args = {"timesortfrom": time_from, "timesortto": time_to, "limitnum": 50}
        for _ in range(4):
            data = await self.call_ajax(sesskey, "core_calendar_get_action_events_by_timesort", args.copy())
            if not isinstance(data, dict) or not isinstance(data.get("events"), list):
                raise MoodleError("Некорректный ответ календаря Moodle", 502)
            page = data["events"]
            if any(not isinstance(item, dict) or type(item.get("id")) is not int for item in page):
                raise MoodleError("Некорректные события календаря Moodle", 502)
            events.extend(page)
            if len(page) < 50:
                break
            args["aftereventid"] = page[-1]["id"]
        return events

    async def touch_session(self, sesskey: str) -> int:
        """Продлевает сессию и получает остаток её срока одним HTTP-запросом."""
        if not sesskey:
            raise MoodleAuthError("Отсутствует ключ сессии Moodle")
        try:
            url = f"{self.base_url}/lib/ajax/service.php?sesskey={sesskey}&info=core_session_touch"
            payload = [
                {"index": 0, "methodname": "core_session_touch", "args": {}},
                {"index": 1, "methodname": "core_session_time_remaining", "args": {}},
            ]
            resp = await self.session.post(url, json=payload, timeout=6, follow_redirects=False)
            if resp.status_code == 401:
                raise MoodleAuthError("Сессия Moodle завершена, войдите снова")
            if 300 <= resp.status_code < 400:
                destination = urlparse(urljoin(self.base_url, resp.headers.get("Location", "")))
                if destination.netloc == urlparse(self.base_url).netloc and destination.path.endswith("/login/index.php"):
                    raise MoodleAuthError("Сессия Moodle завершена, войдите снова")
                raise MoodleError("Неожиданное перенаправление службы сессий Moodle", 502)
            resp.raise_for_status()
            data = resp.json()
        except (httpx.HTTPError, ValueError):
            # Исключение httpx может содержать URL с sesskey.
            raise MoodleError("Не удалось связаться со службой сессий Moodle", 502) from None
        auth_codes = {"servicerequireslogin", "requireloginerror", "invalidsesskey", "notloggedin",
                      "sessionerroruser", "sessionexpired"}
        if isinstance(data, dict) and isinstance(data.get("errorcode"), str) and data["errorcode"] in auth_codes:
            raise MoodleAuthError("Сессия Moodle завершена, войдите снова")
        if not isinstance(data, list):
            raise MoodleError("Некорректный ответ службы сессий Moodle", 502)
        for item in data:
            if not isinstance(item, dict):
                raise MoodleError("Некорректный ответ службы сессий Moodle", 502)
            if item.get("error") is True:
                error = item.get("exception") or {}
                code = error.get("errorcode") if isinstance(error, dict) else None
                if isinstance(code, str) and code in auth_codes:
                    raise MoodleAuthError("Сессия Moodle завершена, войдите снова")
                raise MoodleError("Служба сессий Moodle временно недоступна", 502)
        if len(data) != 2 or any(item.get("error") is not False for item in data) or data[0].get("data") is not True:
            raise MoodleError("Некорректный ответ службы сессий Moodle", 502)
        remaining = data[1].get("data")
        if not isinstance(remaining, dict):
            raise MoodleError("Не удалось определить срок сессии Moodle", 502)
        seconds, user_id = remaining.get("timeremaining"), remaining.get("userid")
        if type(seconds) is not int or type(user_id) is not int:
            raise MoodleError("Некорректный срок сессии Moodle", 502)
        if seconds <= 0 or user_id <= 0:
            raise MoodleAuthError("Сессия Moodle завершена, войдите снова")
        return seconds

    @staticmethod
    def session_timeout(*pages: str) -> int | None:
        for page in pages:
            match = re.search(r'"sessiontimeout"\s*:\s*(\d+)', page)
            if match and int(match[1]) > 0:
                return int(match[1])
        return None


def extract_group_from_profile_html(profile_html: str) -> str | None:
    """Извлекает название академической группы из HTML профиля Moodle (/user/profile.php)."""
    if not profile_html:
        return None
    soup = BeautifulSoup(profile_html, "html.parser")
    # Ищем блок <dt>Учебная группа</dt><dd>ПрИ-401</dd>
    dt = soup.find(
        lambda e: e.name in ("dt", "th")
        and any(k in e.get_text(strip=True).lower() for k in ["учебная группа", "академическая группа", "группа"])
    )
    if dt:
        dd = dt.find_next_sibling(["dd", "td"])
        if dd:
            val = _clean_text(dd.get_text())
            if val:
                return val

    # Также проверяем текстовые ноды дерева профиля
    for node in soup.select(".profile_tree li, .userprofile li, .node_category li"):
        text = node.get_text(" ", strip=True)
        m = re.search(r"(?:учебная\s+группа|академическая\s+группа)\s*[:—–-]?\s*(.+)", text, re.IGNORECASE)
        if m:
            value = m.group(1).strip()
            tag = COURSE_GROUP_TAG.match(value)
            return tag.group() if tag else value

    return None


def extract_student_group_info(
    courses: list[dict[str, Any]],
    profile_html: str = "",
) -> tuple[str, int, int]:
    """
    Анализирует курсы и профиль студента Moodle и определяет:
    (направление, номер курса, номер группы), например ('ПрИ', 4, 1).
    """
    profile_key = parse_group_name(extract_group_from_profile_html(profile_html) or "")
    if profile_key:
        return direction_name(profile_key), profile_key.course, profile_key.number
    year_pattern = re.compile(r"(\d{4})\s*[-–—]\s*(\d{4})")
    years_found: list[int] = []
    course_items: list[tuple[int, str]] = []

    for c in courses:
        title = c.get("fullname", "") or ""
        short = c.get("shortname", "") or ""
        text = f"{title} {short}"
        m = year_pattern.search(text)
        if m:
            start_y = int(m.group(1))
            years_found.append(start_y)
            course_items.append((start_y, text))
        else:
            course_items.append((0, text))

    latest_year = max(years_found, default=0)

    # Приоритет курсам последнего учебного года (если указан)
    if latest_year > 0:
        current_courses = [t for y, t in course_items if y == latest_year]
    else:
        current_courses = [t for _, t in course_items]

    dir_course_scores: Counter[tuple[str, int]] = Counter()

    for text in current_courses:
        parsed_tags = _course_tags(text)

        unique_dirs = set((d, c) for d, c, _ in parsed_tags)
        is_exclusive = len(unique_dirs) == 1

        for d, c, num in parsed_tags:
            weight = 5 if is_exclusive else 1
            dir_course_scores[(d, c)] += weight
            if num >= 100:
                dir_course_scores[(d, c)] += 3

    if not dir_course_scores:
        # Fallback: поиск по всем курсам без учета года
        all_text = " \n ".join(t for _, t in course_items)
        for d, course, _ in _course_tags(all_text):
            dir_course_scores[(d, course)] += 1

    if not dir_course_scores:
        return "", 0, 1

    (best_dir, best_course), _ = dir_course_scores.most_common(1)[0]

    # Определяем номер подгруппы (индекс группы: 1, 2, 3...)
    all_current_text = " \n ".join(current_courses)
    curr_sub_matches = [num % 100 for d, course, num in _course_tags(all_current_text)
                        if d == best_dir and course == best_course and num >= 100]

    group_idx = 1
    if curr_sub_matches:
        group_idx = Counter(int(m) for m in curr_sub_matches).most_common(1)[0][0]
    else:
        all_text = " \n ".join(t for _, t in course_items)
        hist_sub_matches = [num % 100 for d, _, num in _course_tags(all_text) if d == best_dir and num >= 100]
        if hist_sub_matches:
            group_idx = Counter(int(m) for m in hist_sub_matches).most_common(1)[0][0]

    return best_dir, best_course, group_idx


def _course_tags(text: str) -> list[tuple[str, int, int]]:
    tags = []
    for match in COURSE_GROUP_TAG.finditer(text):
        name = match.group()
        key = parse_group_name(name)
        if key:
            tags.append((direction_name(key), key.course, key.course * 100 + key.number))
            continue
        legacy = re.fullmatch(rf"({'|'.join(COURSE_DIRECTIONS)}){GROUP_SEPARATOR}(\d{{1,3}})", name, re.IGNORECASE)
        if legacy:
            direction, number = legacy.groups()
            num = int(number)
            course = num if len(number) == 1 else int(number[0])
            tags.append((COURSE_DIRECTIONS[direction.upper()], course, num))
    return tags


def match_student_group(
    courses: list[dict[str, Any]],
    profile_html: str,
    known_groups: list[Group],
) -> Group | None:
    """
    Автоматически сопоставляет студента с одной из академических групп из БД.
    Анализирует профиль студента Moodle (/user/profile.php) и названия курсов.
    """
    if not known_groups and not courses and not profile_html:
        return None

    # 0. Первоочередная проверка: прямое поле «Учебная группа» со страницы профиля Moodle
    explicit_group_name = extract_group_from_profile_html(profile_html)
    if explicit_group_name:
        norm_explicit = group_key(explicit_group_name)
        for g in known_groups:
            if group_key(g.name) == norm_explicit:
                return g
        # Разобранное поле профиля надёжнее общих курсов бакалавров и магистров.
        if parse_group_name(explicit_group_name):
            return None

    # Сначала пытаемся извлечь семантическую информацию: направление, курс и индекс группы
    direction, course_num, group_idx = extract_student_group_info(courses, profile_html)

    if direction and course_num:
        level = level_of(direction)
        canonical_short = f"{direction}-{course_num}{group_idx:02d}"
        candidates_norm = {group_key(canonical_short)}

        # 1. Поиск прямого соответствия каноническому названию группы в known_groups
        for g in known_groups:
            norm_name = group_key(g.name)
            if norm_name in candidates_norm:
                return g

        # 2. Поиск по направлению и курсу среди known_groups
        matched_by_course_and_dir = [
            g for g in known_groups
            if g.course == course_num and level_of(direction_of(g.name) or g.direction) == level and (
                ((direction_of(g.name) or g.direction or "").upper() == direction.upper())
                or direction.lower() in g.name.lower()
            )
        ]
        if len(matched_by_course_and_dir) == 1:
            return matched_by_course_and_dir[0]
        elif len(matched_by_course_and_dir) > 1:
            idx_str = str(group_idx)
            two_digit_idx = f"{group_idx:02d}"
            for g in matched_by_course_and_dir:
                if g.name.endswith(two_digit_idx) or g.name.endswith(f"{course_num}{idx_str}"):
                    return g
            return matched_by_course_and_dir[0]

    if not known_groups:
        return None

    # 3. Общий весовой поиск по текстовым совпадениям (для нестандартных групп вроде КБ-301)
    corpus_items: list[str] = []
    for c in courses:
        for key in ("fullname", "displayname", "shortname"):
            val = c.get(key)
            if val and isinstance(val, str):
                corpus_items.append(val)

    if profile_html:
        soup = BeautifulSoup(profile_html, "html.parser")
        for s in soup(["script", "style"]):
            s.decompose()
        corpus_items.append(soup.get_text(" ", strip=True))

    full_text = " \n ".join(corpus_items)
    normalized_full_text = normalize_group_key(full_text)

    scores: Counter[int] = Counter()
    for group in known_groups:
        if direction and level_of(direction_of(group.name) or group.direction) != level_of(direction):
            continue
        exact_name = group.name.strip()
        norm_group_name = normalize_group_key(exact_name)

        pattern = re.compile(re.escape(exact_name), re.IGNORECASE)
        exact_matches = len(pattern.findall(full_text))
        if exact_matches > 0:
            scores[group.id] += exact_matches * 10

        if norm_group_name and norm_group_name in normalized_full_text:
            scores[group.id] += 5

        suffix_match = re.search(r"([А-ЯЁа-яё]+б?[-–—]?\d{2,3})$", exact_name)
        if suffix_match:
            suffix = suffix_match.group(1)
            norm_suffix = normalize_group_key(suffix)
            if norm_suffix in normalized_full_text:
                scores[group.id] += 3

    if scores:
        best_group_id, best_score = scores.most_common(1)[0]
        if best_score > 0:
            return next((g for g in known_groups if g.id == best_group_id), None)

    return None


async def detect_student_group(
    db: AsyncSession, courses: list[dict[str, Any]], profile_html: str, *, create_missing: bool = True,
) -> Group | None:
    groups = list(await db.scalars(select(Group).order_by(Group.id)))
    detected = match_student_group(courses, profile_html, groups)
    explicit = extract_group_from_profile_html(profile_html)
    if detected is not None:
        if explicit and group_key(explicit) == group_key(detected.name):
            detected.name = preferred_name(detected.name, explicit)
            detected.direction = direction_of(detected.name)
        for course in courses:
            for field in ("fullname", "shortname"):
                for tag in COURSE_GROUP_TAG.finditer(course.get(field) or ""):
                    name = tag.group()
                    if is_official(name) and group_key(name) == group_key(detected.name):
                        detected.name = preferred_name(detected.name, name)
                        detected.direction = direction_of(detected.name)
        return detected

    if not create_missing:
        return None

    name = explicit
    key = parse_group_name(name or "")
    if not name:
        direction, course, number = extract_student_group_info(courses)
        key = parse_group_name(f"{direction}-{course}{number:02d}") if direction and course else None
        name = official_name(key) if key else (f"{direction}-{course}{number:02d}" if direction and course else None)
    elif key:
        name = official_name(key)
    if not name:
        return None
    existing = await find_group(db, name)
    if existing is not None:
        return existing
    course_match = re.search(r"\d", name)
    course = key.course if key else int(course_match.group()) if course_match else 1
    group = Group(name=name, course=course, direction=direction_of(name))
    db.add(group)
    await db.flush()
    return group


async def authenticate_and_detect_student(
    db: AsyncSession,
    username: str,
    password: str,
) -> MoodleSessionData:
    """
    Проводит аутентификацию в Moodle ЧелГУ, получает профиль и автоматически
    определяет группу студента из базы.
    """
    settings = get_settings()
    now = datetime.now(timezone.utc)

    # Dev / Mock режим для локальной разработки
    if settings.moodle_mock:
        groups = (await db.scalars(select(Group))).all()
        logger.info("Вход в тестовом режиме Moodle")
        if not groups:
            raise MoodleGroupError("В базе нет ни одной группы. Загрузите расписание перед входом.")
        # Берем первую доступную группу или ищем по имени в логине
        selected_group = groups[0]
        for g in groups:
            if normalize_group_key(g.name) in normalize_group_key(username):
                selected_group = g
                break

        return MoodleSessionData(
            moodle_id=f"mock_{hash(username) % 100000}",
            moodle_username=username,
            full_name=f"Студент {username.capitalize()}",
            group=selected_group,
            cookies={"MoodleSession": "mock_cookie_val"},
            sesskey="mock_sesskey_123",
            expires_at=now + timedelta(hours=2),
            timeout_seconds=7200,
        )

    async with MoodleClient() as client:
        dashboard_html, initial_sesskey = await client.execute_login(username, password)
        full_name, moodle_id, profile_sesskey, profile_html = await client.get_profile_info()
        sesskey = profile_sesskey or initial_sesskey
        courses = await client.get_enrolled_courses(sesskey)
        timeout_seconds = client.session_timeout(dashboard_html, profile_html) or await client.touch_session(sesskey)
        expires_at = datetime.now(timezone.utc) + timedelta(seconds=timeout_seconds)
        cookies = client.cookies()

    detected_group = await detect_student_group(db, courses, profile_html)

    if detected_group is None:
        raise MoodleGroupError()

    return MoodleSessionData(
        moodle_id=moodle_id,
        moodle_username=username,
        full_name=full_name,
        group=detected_group,
        cookies=cookies,
        sesskey=sesskey,
        expires_at=expires_at,
        timeout_seconds=timeout_seconds,
    )


async def save_or_update_student(
    db: AsyncSession,
    moodle_data: MoodleSessionData,
    device_key: str | None,
    ip: str | None,
) -> tuple[User, bool]:
    """
    Создает или обновляет запись пользователя User по данным Moodle.
    Шифрует сессию и привязывает академическую группу. Пароль не принимает.
    """
    # Общий ID-заглушка не должен связывать разные учетные записи.
    if not moodle_data.moodle_id or moodle_data.moodle_id == "unknown":
        raise MoodleError("Не удалось определить идентификатор пользователя Moodle", 502)

    now = datetime.now(timezone.utc)

    # Ищем существующего пользователя по moodle_id или moodle_username
    user = await db.scalar(
        select(User).where(
            (User.moodle_id == moodle_data.moodle_id)
            | (User.moodle_username == moodle_data.moodle_username)
        ).with_for_update(of=User)
    )

    if user is None:
        # Также проверяем совпадение по ФИО, если пользователь был заведен до внедрения Moodle
        user = await db.scalar(
            select(User).where(
                User.full_name == moodle_data.full_name,
                User.moodle_id.is_(None),
            ).with_for_update(of=User)
        )

    group_changed = False

    if user is None:
        user = User(
            full_name=moodle_data.full_name,
            group_id=moodle_data.group.id,
            moodle_id=moodle_data.moodle_id,
            moodle_username=moodle_data.moodle_username,
            moodle_auth_error=False,
            created_at=now,
            last_seen_at=now,
        )
        db.add(user)
        group_changed = True
    else:
        # Группу, закреплённую вручную, Moodle не перезаписывает.
        keep_group = user.group_locked and user.group_id is not None
        group_changed = not keep_group and user.group_id != moodle_data.group.id
        user.full_name = moodle_data.full_name
        if not keep_group:
            user.group_id = moodle_data.group.id
        user.moodle_id = moodle_data.moodle_id
        user.moodle_username = moodle_data.moodle_username
        user.moodle_auth_error = False
        user.last_seen_at = now

    from app.services.feedback import secret_hash
    from app.services.moodle_sessions import start_session

    if device_key:
        user.device_key_hash = secret_hash(device_key)
    if ip and not user.ip_hash:
        user.ip_hash = secret_hash(ip)

    await db.flush()
    start_session(user, moodle_data, now)
    await db.refresh(user, ["group"])

    if group_changed:
        from app.services.messages import attach_recent_messages

        await attach_recent_messages(db, user, now)

    await db.commit()
    return user, group_changed
