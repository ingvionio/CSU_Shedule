import { ArrowLeft, Bell, CalendarDays, Clock3, Map as MapIcon, MapPin, Menu, MessageCircleQuestion, UserRound } from 'lucide-react'

import type { Day, Lesson, MovePoint, TimeSlot, View } from './types'
import type { Deadline } from './api/types'
import type { ReactNode } from 'react'

export function PersonalNotePreview({ body, onOpen }: { body: string; onOpen?: () => void }) {
  const text = <span className="private-note-text">{body.replace(/\s+/g, ' ').trim()}</span>
  return onOpen
    ? <button type="button" className="private-note-preview" aria-haspopup="dialog" aria-label="Открыть мою заметку к паре" onClick={onOpen}>{text}</button>
    : <div className="private-note-preview">{text}</div>
}

const WEEKDAY_NAMES = ['Понедельник', 'Вторник', 'Среда', 'Четверг', 'Пятница', 'Суббота', 'Воскресенье']
const WEEKDAY_SHORT = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс']

/** Пометки для статусов временных изменений. Для `regular` пометки нет. */
const STATUS_LABELS: Record<string, string> = {
  changed: 'Изменено',
  cancelled: 'Отменено',
  moved_out: 'Перенесено',
  moved_in: 'Перенос',
  added: 'Новое',
}

/** CSS-класс карточки: зачёркнутые отменённые и перенесённые с этого времени. */
function statusClass(status: string): string {
  if (status === 'cancelled' || status === 'moved_out') return 'cancelled'
  if (status === 'regular') return ''
  return 'changed'
}

export function dayLabel(date: string): string {
  return new Date(date).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', timeZone: 'UTC' })
}

/** «23 октября, 13:15–14:45» — куда или откуда перенесена пара. */
function pointLabel(point: MovePoint): string {
  return `${dayLabel(point.date)}, ${point.start_time}–${point.end_time}`
}

/** Прежние значения изменённой пары: «ауд. 132Б», «13:15–14:45»… */
function originalLabel(lesson: Lesson): string | null {
  const original: Record<string, unknown> | null | undefined = lesson.change?.original
  if (!original) return null
  const parts: string[] = []
  if ('start_time' in original || 'end_time' in original) {
    parts.push(`${original.start_time ?? lesson.start_time}–${original.end_time ?? lesson.end_time}`)
  }
  if ('subject' in original) parts.push(String(original.subject))
  if ('type' in original) parts.push((original.type as { name: string }).name)
  if ('teacher' in original) parts.push(original.teacher ? String(original.teacher) : 'без преподавателя')
  if ('room' in original) parts.push(original.room ? `ауд. ${original.room}` : 'без аудитории')
  return parts.length ? `Было: ${parts.join(', ')}` : null
}

/** Пояснения к изменённой паре для студента и админа. */
export function changeDetails(lesson: Lesson): string[] {
  const change = lesson.change
  if (!change || !('kind' in change)) return []
  return [
    change.moved_to && `Перенесена на ${pointLabel(change.moved_to)}`,
    change.moved_from && `Перенесена с ${pointLabel(change.moved_from)}`,
    originalLabel(lesson),
    change.comment,
  ].filter((line): line is string => Boolean(line))
}

export function dayNumber(date: string): string {
  return String(new Date(date).getDate())
}

/**
 * Диапазон недели: «19–25 октября», а если неделя переходит в другой месяц —
 * «28 сентября – 4 октября». Месяц нужен в родительном падеже, поэтому
 * берётся из форматирования полной даты, а не из `{ month: 'long' }`.
 */
export function weekRangeLabel(start: string, end: string): string {
  const sameMonth = new Date(start).getMonth() === new Date(end).getMonth()
  return sameMonth
    ? `${dayNumber(start)}–${dayLabel(end)}`
    : `${dayLabel(start)} – ${dayLabel(end)}`
}

function minutesOf(time: string): number {
  const [hours, minutes] = time.split(':').map(Number)
  return hours * 60 + minutes
}

/**
 * Группирует пары дня по строкам сетки. В одну клетку может попасть несколько
 * пар (например, разные подгруппы) — тогда они показываются одна под другой,
 * а не накладываются друг на друга.
 */
function groupByRow(lessons: Lesson[], rowOf: (lesson: Lesson) => number): [number, Lesson[]][] {
  const byRow = new Map<number, Lesson[]>()
  for (const lesson of lessons) {
    const row = rowOf(lesson)
    byRow.set(row, [...(byRow.get(row) ?? []), lesson])
  }
  return [...byRow.entries()].sort(([a], [b]) => a - b)
}

export function Brand({ onHome }: { onHome?: () => void }) {
  const image = <img src="/icons/iit-shield.png" alt="ИИТ" width="36" height="44" />
  return onHome
    ? <button type="button" className="brand brand-link" aria-label="На главную" onClick={onHome}>{image}</button>
    : <div className="brand" aria-label="Институт информационных технологий ЧелГУ">{image}</div>
}

export function Header({
  title,
  onBack,
  subtitle,
  onMenu,
  onHome,
  accountAction,
  notificationAction,
}: {
  title: string
  onBack?: () => void
  subtitle?: string
  onMenu?: () => void
  onHome?: () => void
  accountAction?: { label: string; onClick: () => void }
  notificationAction?: { unread: number; onClick: () => void }
}) {
  return (
    <header className={`topbar${accountAction || notificationAction ? ' topbar-with-actions' : ''}`}>
      {onBack
        ? <button className="icon-button" aria-label="Назад" onClick={onBack}><ArrowLeft size={20} /></button>
        : <Brand onHome={onHome} />}
      <div className="topbar-title">
        <strong>{title}</strong>
        {subtitle && <span>{subtitle}</span>}
      </div>
      <div className="topbar-actions">
      {accountAction && <button type="button" className="topbar-account" onClick={accountAction.onClick}>{accountAction.label}</button>}
      {onMenu
        ? <button className="icon-button" aria-label="Меню" onClick={onMenu}><Menu size={20} /></button>
        : <span className="icon-button placeholder" aria-hidden="true" />}
      {notificationAction && <NotificationButton {...notificationAction} />}
      </div>
    </header>
  )
}

export function NotificationButton({ unread, onClick }: { unread: number; onClick: () => void }) {
  return (
    <button type="button" className="icon-button notification-button" onClick={onClick}
      aria-label={unread ? `Сообщения, непрочитанных: ${unread}` : 'Сообщения'} title="Сообщения">
      <Bell size={20} />
      {unread > 0 && <span className="nav-badge" aria-hidden="true">{unread > 99 ? '99+' : unread}</span>}
    </button>
  )
}

function timeLabel(lesson: Lesson): string {
  if (!lesson.start_time) return 'Время не указано'
  return lesson.end_time ? lesson.start_time + '–' + lesson.end_time : lesson.start_time
}

function eventClass(lesson: Lesson): string {
  return lesson.event ? ' schedule-event schedule-event-' + lesson.type.code : ''
}

function EventDetails({ lesson, groupName }: { lesson: Lesson; groupName?: string }) {
  if (!lesson.event) return null
  const original = lesson.change?.original
  const others = lesson.event.groups.filter(name => name !== groupName)
  return <>
    {original && <p className="event-original">
      {'date' in original && <del>{dayLabel(String(original.date))}</del>}
      {'start_time' in original && <del>{original.start_time ? String(original.start_time) : 'Время не указано'}</del>}
      {'room' in original && <del>{original.room ? 'Ауд. ' + String(original.room) : 'Аудитория не указана'}</del>}
    </p>}
    {lesson.event.note && <p className="event-note">{lesson.event.note}</p>}
    {others.length > 0 && <p className="event-groups">Вместе с {others.join(', ')}</p>}
  </>
}

/** Подпись времени: номер пары сверху, если она стоит по звонку, и время под ним. */
function LessonTime({ lesson }: { lesson: Lesson }) {
  return (
    <div className="lesson-time">
      <Clock3 size={14} />
      <span>
        {lesson.slot !== null && <b>{lesson.slot} пара</b>}
        <i>{timeLabel(lesson)}</i>
      </span>
    </div>
  )
}

export function OnlineLessonLink({ lesson }: { lesson: Lesson }) {
  if (!lesson.online_url || !/^https?:\/\//i.test(lesson.online_url)) return null
  return <a className="button button-secondary lesson-online-link" href={lesson.online_url}
    target="_blank" rel="noopener noreferrer"
    onClick={(event) => event.stopPropagation()}
    onKeyDown={(event) => {
      if (event.key === 'Enter' || event.key === ' ') event.stopPropagation()
    }}>Подключиться</a>
}

export function LessonCard({ lesson, children, onOpen, groupName }: { lesson: Lesson; children?: ReactNode; onOpen?: () => void; groupName?: string }) {
  const label = STATUS_LABELS[lesson.status]
  if (lesson.event) onOpen = undefined

  return (
    <article className={`lesson-card ${statusClass(lesson.status)}${eventClass(lesson)}${onOpen ? ' lesson-card-selectable' : ''}`}
      role={onOpen ? 'button' : undefined}
      tabIndex={onOpen ? 0 : undefined}
      aria-haspopup={onOpen ? 'dialog' : undefined}
      onClick={onOpen}
      onKeyDown={onOpen ? (event) => {
        if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onOpen() }
      } : undefined}>
      <LessonTime lesson={lesson} />
      <div className="lesson-main">
        <div className="lesson-heading">
          <h3>{lesson.subject}</h3>
          {lesson.event && <span className="badge event-type-badge">{lesson.type.name}</span>}
          {label && (
            <span className={`badge ${lesson.status === 'cancelled' ? 'badge-cancelled' : 'badge-changed'}`}>
              {label}
            </span>
          )}
        </div>
        {changeDetails(lesson).map((line) => <p className="change-note" key={line}>{line}</p>)}
        <EventDetails lesson={lesson} groupName={groupName} />
        {lesson.stream_diff?.length ? <span className="stream-diff-mark" title={lesson.stream_diff.join('\n')}>У групп по-разному</span> : null}
        <div className="lesson-meta">
          {!lesson.event && <span>{lesson.type.name}</span>}
          {lesson.subgroup !== null && <span>{lesson.subgroup} подгруппа</span>}
          {lesson.teacher && <span><UserRound size={13} />{lesson.teacher}</span>}
          {lesson.online_url ? <span>Онлайн</span>
            : lesson.room && <span><MapPin size={13} />{lesson.room === 'ФОК' ? 'ФОК' : `Ауд. ${lesson.room}`}</span>}
        </div>
        <OnlineLessonLink lesson={lesson} />
      </div>
      {children && <div className="lesson-extras">{children}</div>}
    </article>
  )
}

/** Склонение: 1 пара, 2 пары, 5 пар. */
function lessonsCount(count: number): string {
  if (count === 0) return 'Нет пар'
  const last = count % 10
  const tens = count % 100
  if (last === 1 && tens !== 11) return `${count} пара`
  if (last >= 2 && last <= 4 && (tens < 12 || tens > 14)) return `${count} пары`
  return `${count} пар`
}

function SchedulePending() {
  return <div className="state-note schedule-pending" role="status">Методист ещё не загрузил расписание, оно появится позже</div>
}

export function DaySchedule({ day, renderLessonExtras, onLessonClick, schedulePending = false, groupName }: {
  schedulePending?: boolean
  day: Day
  groupName?: string
  renderLessonExtras?: (lesson: Lesson, day: Day) => ReactNode
  onLessonClick?: (lesson: Lesson, day: Day) => void
}) {
  if (schedulePending) return <SchedulePending />
  return (
    <section className="day-section">
      <div className="day-heading">
        <div>
          <h2>{WEEKDAY_NAMES[day.weekday - 1]}</h2>
          <span>{dayLabel(day.date)}</span>
        </div>
        <span className="day-count">{lessonsCount(day.lessons.length)}</span>
      </div>
      {day.lessons.length
        ? <div className="lesson-list">
          {day.lessons.map((lesson) => <LessonCard key={lesson.id} lesson={lesson} groupName={groupName}
            onOpen={onLessonClick && lesson.note_key ? () => onLessonClick(lesson, day) : undefined}
          >{renderLessonExtras?.(lesson, day)}</LessonCard>)}
        </div>
        : <div className="empty-day">Занятий нет</div>}
    </section>
  )
}

export function WeekGrid({
  days,
  slots,
  currentMinutes,
  fullWidthTimeLine = false,
  onLessonClick,
  onEventClick,
  onEmptySlotClick,
  notedKeys,
  homeworkCounts,
  schedulePending = false,
  groupName,
  deadlinesByDate,
  onDeadlinesClick,
}: {
  schedulePending?: boolean
  days: Day[]
  groupName?: string
  slots: TimeSlot[]
  currentMinutes: number
  fullWidthTimeLine?: boolean
  onLessonClick?: (lesson: Lesson, day: Day) => void
  /** Клик по событию сессии (экзамен, консультация…) — только в админке. */
  onEventClick?: (lesson: Lesson, day: Day) => void
  onEmptySlotClick?: (day: Day, slot: TimeSlot) => void
  notedKeys?: Set<string>
  homeworkCounts?: Map<string, number>
  deadlinesByDate?: Map<string, Deadline[]>
  onDeadlinesClick?: (date: string) => void
}) {
  if (schedulePending) return <SchedulePending />
  const todayIndex = days.findIndex((day) => day.is_today)
  const gridStart = slots.length ? minutesOf(slots[0].start_time) : 0
  const gridEnd = slots.length ? minutesOf(slots[slots.length - 1].end_time) : 0
  const lineVisible = slots.length > 0 && todayIndex >= 0 && currentMinutes >= gridStart && currentMinutes <= gridEnd
  const nextSlot = slots.findIndex((slot) => minutesOf(slot.start_time) > currentMinutes)
  const timeRow = nextSlot === -1 ? slots.length - 1 : Math.max(0, nextSlot - 1)
  const start = fullWidthTimeLine && slots[timeRow] ? minutesOf(slots[timeRow].start_time) : gridStart
  const end = fullWidthTimeLine && nextSlot > 0 ? minutesOf(slots[nextSlot].start_time) : gridEnd
  const lineTop = end > start ? ((currentMinutes - start) / (end - start)) * 100 : 0

  /** Строка сетки: номер пары, а для пары вне сетки — ближайший по времени слот. */
  const rowOf = (lesson: Lesson): number => {
    if (lesson.slot !== null) {
      const index = slots.findIndex((slot) => slot.number === lesson.slot)
      if (index >= 0) return index
    }
    if (lesson.start_time === null) return 0
    const start = minutesOf(lesson.start_time)
    const nearest = slots.findIndex((slot) => minutesOf(slot.end_time) >= start)
    return nearest >= 0 ? nearest : Math.max(0, slots.length - 1)
  }

  const hasUntimed = days.some(day => day.lessons.some(lesson => lesson.start_time === null))
  const rowOffset = hasUntimed ? 3 : 2
  const renderLesson = (lesson: Lesson, day: Day, slotTime?: string) => {
    const open = lesson.event ? onEventClick : onLessonClick
    const canOpen = Boolean(open)
    return (
      <div
        key={lesson.id}
        className={`grid-lesson ${statusClass(lesson.status)}${eventClass(lesson)} ${canOpen ? 'grid-lesson-selectable' : ''}`}
        title={`${timeLabel(lesson)} · ${lesson.subject} · ${lesson.type.name}`
          + `${lesson.teacher ? ` · ${lesson.teacher}` : ''}${lesson.online_url ? ' · Онлайн' : lesson.room ? ` · ауд. ${lesson.room}` : ''}`
          + (lesson.event && onEventClick ? '\nНажмите, чтобы изменить' : '')
          + (lesson.stream_diff?.length ? `\nУ групп по-разному\n${lesson.stream_diff.join('\n')}` : '')}
        role={canOpen ? 'button' : undefined}
        tabIndex={canOpen ? 0 : undefined}
        onClick={canOpen ? () => open?.(lesson, day) : undefined}
        onKeyDown={canOpen ? (event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            open?.(lesson, day)
          }
        } : undefined}
      >
        {/* В строке «Без времени» подпись уже стоит в столбце часов. */}
        {lesson.start_time !== null && (
          <b className={lesson.start_time === slotTime ? 'grid-time-duplicate' : undefined}>{lesson.start_time}</b>
        )}
        {lesson.stream_diff?.length ? <strong className="stream-diff-mark">У групп по-разному</strong> : null}
        <span>{lesson.subject}</span>
        <small>{lesson.event && <span className="badge event-type-badge">{lesson.type.name}</span>}{!lesson.event && lesson.type.name}{lesson.subgroup !== null ? ` · ${lesson.subgroup} п/гр` : ''}</small>
        <small>{[lesson.teacher, lesson.online_url ? 'Онлайн' : lesson.room].filter(Boolean).join(' · ')}</small>
        <EventDetails lesson={lesson} groupName={groupName} />
        {STATUS_LABELS[lesson.status] && <em>{STATUS_LABELS[lesson.status]}</em>}
        {lesson.note_key && notedKeys?.has(lesson.note_key) && <small className="private-note-mark">Моя заметка</small>}
        {homeworkCounts?.has(`${day.date}:${lesson.id}`) && <small className="lesson-homework-badge">Домашка · {homeworkCounts.get(`${day.date}:${lesson.id}`)}</small>}
      </div>
    )
  }

  return (
    <div className="week-grid-scroll" role="region" aria-label="Сетка расписания на неделю" tabIndex={0}>
      <div className="week-grid" style={{ gridTemplateRows: `auto ${hasUntimed ? 'auto ' : ''}${slots.length ? `repeat(${slots.length}, var(--grid-slot-size, 1fr))` : ''}`,
        gridTemplateColumns: `var(--grid-time-width, 48px) repeat(${days.length}, minmax(var(--grid-day-width, 104px), 1fr))` }}>
        <div className="grid-corner" />
        {days.map((day) => (
          <div className={`grid-day ${day.is_today ? 'today' : ''}`} key={day.date}>
            <b>{WEEKDAY_SHORT[day.weekday - 1]}</b>
            <span>{dayNumber(day.date)}</span>
            {!!deadlinesByDate?.get(day.date)?.length && (
              <button type="button" className={`deadline-mark${deadlinesByDate.get(day.date)!.some(item => item.overdue) ? ' overdue' : ''}`}
                onClick={() => onDeadlinesClick?.(day.date)}>
                Дедлайны · {deadlinesByDate.get(day.date)!.length}
              </button>
            )}
          </div>
        ))}

        {hasUntimed && (
          <div className="grid-time grid-time-untimed" style={{ gridRow: 2, gridColumn: 1 }}>Без времени</div>
        )}
        {hasUntimed && days.map((day, column) => (
          <div className="grid-untimed" key={day.date} style={{ gridColumn: column + 2, gridRow: 2 }}>
            {day.lessons.filter(lesson => lesson.start_time === null).map(lesson => renderLesson(lesson, day))}
          </div>
        ))}
        {slots.map((slot, row) => (
          <div className="grid-time" key={slot.number} style={{ gridRow: row + rowOffset, gridColumn: 1 }}>
            {slot.start_time}
          </div>
        ))}
        {days.map((day, column) => slots.map((slot, row) => (
          <div
            className="grid-cell"
            key={`${day.date}-${slot.number}`}
            style={{ gridColumn: column + 2, gridRow: row + rowOffset }}
          />
        )))}
        {days.map((day, column) => slots.map((slot, row) => {
          const lessons = groupByRow(day.lessons.filter(lesson => lesson.start_time !== null), rowOf).find(([lessonRow]) => lessonRow === row)?.[1] ?? []
          const canAdd = Boolean(onEmptySlotClick && lessons.length === 0)
          return <div
            className={`grid-slot ${canAdd ? 'grid-slot-empty' : ''}`}
            key={`${day.date}-${slot.number}`}
            style={{ gridColumn: column + 2, gridRow: row + rowOffset }}
            onClick={(event) => {
              if (event.target === event.currentTarget) onEmptySlotClick?.(day, slot)
            }}
            role={canAdd ? 'button' : undefined}
            tabIndex={canAdd ? 0 : undefined}
            aria-label={canAdd ? `Добавить пару: ${dayLabel(day.date)}, ${slot.start_time}` : undefined}
            onKeyDown={(event) => {
              if ((event.key === 'Enter' || event.key === ' ') && canAdd) {
                event.preventDefault()
                onEmptySlotClick?.(day, slot)
              }
            }}
          >
            {lessons.map((lesson) => renderLesson(lesson, day, slot.start_time))}
          </div>
        }))}
        {lineVisible && (
          <div
            className={`current-time-track${fullWidthTimeLine ? ' current-time-track-wide' : ''}`}
            style={{
              gridColumn: fullWidthTimeLine ? '1 / -1' : todayIndex + 2,
              gridRow: fullWidthTimeLine ? rowOffset + timeRow : `${rowOffset} / span ${slots.length}`,
            }}
          >
            <div className="current-time-line" style={{ top: `${lineTop}%` }} />
            <div className="current-time-label" style={{ top: `${lineTop}%` }}>
              {`${String(Math.floor(currentMinutes / 60)).padStart(2, '0')}:${String(currentMinutes % 60).padStart(2, '0')}`}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

export function BottomNav({
  view,
  onNavigate,
  feedbackUnread = 0,
}: {
  view: View
  onNavigate: (view: View) => void
  feedbackUnread?: number
}) {
  const items = [
    { label: 'Расписание', icon: CalendarDays, target: 'day' as View },
    { label: 'Карта', icon: MapIcon, target: 'map' as View },
    { label: 'Обращения', icon: MessageCircleQuestion, target: 'feedback' as View, badge: feedbackUnread },
    { label: 'Профиль', icon: UserRound, target: 'group' as View },
  ]

  return (
    <nav className="bottom-nav student-nav" aria-label="Разделы приложения">
      {items.map(({ label, icon: Icon, target, badge }) => {
        const active = view === target || (target === 'day' && (view === 'week' || view === 'session'))
        return (
        <button
          key={label}
          className={`nav-item ${active ? 'active' : ''}`}
          aria-current={active ? 'page' : undefined}
          onClick={() => onNavigate(target)}
        >
          <span className="nav-icon">
            <Icon size={18} />
            {badge ? <b className="nav-badge" aria-label={`непрочитанных: ${badge}`}>{badge > 99 ? '99+' : badge}</b> : null}
          </span>
          <span>{label}{target === 'feedback' && <span className="nav-label-long"> и справки</span>}</span>
        </button>
        )
      })}
    </nav>
  )
}
