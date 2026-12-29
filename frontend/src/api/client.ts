import type {
  DeadlineList,
  ExamKind, ExamInput, ExamEvent, ExamImportReport, ExamImportHistory,
  ImportHistory,
  SemesterImportReport,
  WeeklyImportReport,
  AdminFeedback,
  AdminMessage,
  AdminMessageDetail,
  RemindOut,
  Catalog,
  CurrentWeek,
  Day,
  Direction,
  Inbox,
  InboxMessage,
  MessageInput,
  Student,
  StudentProfile,
  StudentTokenResponse,
  FeedbackFolder,
  FeedbackInput,
  FeedbackRecipient,
  FeedbackUpdate,
  Group,
  MyFeedback,
  RecipientUpdate,
  LessonType,
  OverrideCreated,
  OverrideInput,
  TimeSlot,
  TokenResponse,
  WeekSchedule,
  GroupHomework,
  HomeworkInput,
  HomeworkList,
  HomeworkPatch,
  GroupEditor,
  PersonalNote,
  NoteInput,
  ProductSummary,
  ProductUserDetail,
  ProductUserEvents,
  ProductUserFilters,
  ProductUsers,
} from './types'

import { APP_VERSION, clientPlatform } from './analytics'

const BASE_URL = (import.meta.env.VITE_API_URL ?? '') + '/api/v1'

export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message)
  }
}

type RequestOptions = {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  body?: unknown
  /** JWT для защищённых маршрутов. */
  token?: string
  /** Ключ устройства для статистики обращений. */
  feedbackToken?: string
}

async function request<T>(path: string, { method = 'GET', body, token, feedbackToken }: RequestOptions = {}): Promise<T> {
  // Платформа и версия нужны статистике входов (ЛК продукта).
  const headers: Record<string, string> = { 'X-Client-Platform': clientPlatform() }
  if (APP_VERSION) headers['X-Client-Version'] = APP_VERSION
  const isForm = body instanceof FormData
  if (body !== undefined && !isForm) headers['Content-Type'] = 'application/json'
  if (token) headers.Authorization = `Bearer ${token}`
  if (feedbackToken) headers['X-Feedback-Token'] = feedbackToken

  let response: Response
  try {
    response = await fetch(BASE_URL + path, {
      method,
      headers,
      body: isForm ? body : body === undefined ? undefined : JSON.stringify(body),
    })
  } catch {
    throw new ApiError('Нет связи с сервером расписания', 0)
  }

  if (response.status === 204) return undefined as T

  if (!response.ok) {
    // Бэкенд присылает причину в detail, её можно показать как есть.
    // У ошибок валидации (422 от FastAPI) detail — список, берём первое сообщение.
    const payload = await response.json().catch(() => null)
    const detail = Array.isArray(payload?.detail) ? payload.detail[0]?.msg : payload?.detail
    throw new ApiError(detail ?? `Ошибка запроса (${response.status})`, response.status)
  }

  return response.json() as Promise<T>
}

/** Скачивает файл с авторизацией: обычная ссылка не передаст заголовок Bearer. */
async function downloadFile(path: string, token: string, filename: string): Promise<void> {
  let response: Response
  try {
    response = await fetch(BASE_URL + path, { headers: { Authorization: `Bearer ${token}` } })
  } catch {
    throw new ApiError('Нет связи с сервером расписания', 0)
  }
  if (!response.ok) {
    const payload = await response.json().catch(() => null)
    throw new ApiError(payload?.detail ?? `Не удалось скачать файл (${response.status})`, response.status)
  }
  const url = URL.createObjectURL(await response.blob())
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.append(link)
  link.click()
  link.remove()
  // Ссылку освобождаем позже: браузеру нужно время начать загрузку.
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

export const api = {
  deadlines: (token: string, start: string, end: string) =>
    request<DeadlineList>(`/me/deadlines?${new URLSearchParams({ start, end })}`, { token }),
  adminExams: (token: string, filters: { kind: string; course: string; group_id: string }) => {
    const params = new URLSearchParams(Object.entries(filters).filter(([, value]) => value !== ''))
    return request<ExamEvent[]>('/admin/exams?' + params, { token })
  },
  examImports: (token: string) => request<ExamImportHistory[]>('/admin/exams/imports', { token }),
  importExams: (token: string, file: File, kind: ExamKind, apply: boolean) => {
    const body = new FormData()
    body.append('file', file)
    return request<ExamImportReport>('/admin/exams/import?kind=' + kind + '&apply=' + apply, { method: 'POST', body, token })
  },
  createExam: (token: string, body: ExamInput) => request<ExamEvent>('/admin/exams', { method: 'POST', body, token }),
  patchExam: (token: string, id: number, body: Partial<ExamInput>) => request<ExamEvent>('/admin/exams/' + id, { method: 'PATCH', body, token }),
  cancelExam: (token: string, id: number, cancelled: boolean) => request<ExamEvent>('/admin/exams/' + id + '/' + (cancelled ? 'cancel' : 'restore'), { method: 'POST', token }),
  deleteExam: (token: string, id: number) => request<void>('/admin/exams/' + id, { method: 'DELETE', token }),
  imports: (token: string) => request<ImportHistory[]>('/admin/imports', { token }),
  importWeekly: (token: string, files: File[], dryRun: boolean, skipErrors: boolean) => {
    const body = new FormData()
    files.forEach((file) => body.append('files', file))
    body.append('dry_run', String(dryRun))
    body.append('skip_errors', String(skipErrors))
    return request<WeeklyImportReport>('/admin/imports/weekly', { method: 'POST', body, token })
  },
  importSemester: (token: string, file: File, dryRun: boolean) => {
    const body = new FormData()
    body.append('file', file)
    body.append('dry_run', String(dryRun))
    return request<SemesterImportReport>('/admin/imports/semester', { method: 'POST', body, token })
  },
  notes: (token: string) => request<PersonalNote[]>('/me/notes', { token }),
  saveNote: (token: string, body: NoteInput) => request<PersonalNote>('/me/notes', { method: 'POST', token, body }),
  deleteNote: (token: string, id: number, version: number) => request<void>(`/me/notes/${id}?version=${version}`, { method: 'DELETE', token }),
  groups: (query = '') => request<Group[]>(`/groups${query ? `?q=${encodeURIComponent(query)}` : ''}`),
  timeSlots: () => request<TimeSlot[]>('/time-slots'),
  lessonTypes: () => request<LessonType[]>('/lesson-types'),
  currentWeek: () => request<CurrentWeek>('/weeks/current'),
  // events=1: этот клиент умеет показывать экзамены (старые APK их не получают).
  schedule: (groupId: number, week?: number) =>
    request<WeekSchedule>(`/groups/${groupId}/schedule?events=1${week ? `&week=${week}` : ''}`),
  scheduleAtDate: (groupId: number, date: string) =>
    request<WeekSchedule>(`/groups/${groupId}/schedule?events=1&day=${encodeURIComponent(date)}`),
  streamSchedule: (token: string, groupIds: number[], week: number) => {
    const params = new URLSearchParams(groupIds.map((id) => ['group_ids', String(id)]))
    params.set('week', String(week))
    return request<WeekSchedule>(`/admin/stream-schedule?${params}`, { token })
  },

  productLogin: (login: string, password: string) =>
    request<TokenResponse>('/auth/product/login', { method: 'POST', body: { login, password } }),
  reportVersionLaunch: (token: string, body: {
    device_key: string; platform: string; app_version: string; events: { name: 'version_launch'; started_at: string }[]
  }) => request<void>('/events', { method: 'POST', token, body }),
  productSummary: (token: string, start: string, end: string) =>
    request<ProductSummary>(`/product/summary?${new URLSearchParams({ start, end })}`, { token }),
  productUsers: (token: string, filters: ProductUserFilters) => {
    const query = new URLSearchParams({
      sort: filters.sort, order: filters.order, limit: String(filters.limit), offset: String(filters.offset),
    })
    if (filters.q?.trim()) query.set('q', filters.q.trim())
    if (filters.group_id) query.set('group_id', String(filters.group_id))
    if (filters.platform) query.set('platform', filters.platform)
    for (const key of ['last_seen_from', 'last_seen_to', 'created_from', 'created_to', 'app_version', 'start', 'end'] as const) {
      if (filters[key]) query.set(key, filters[key]!)
    }
    return request<ProductUsers>(`/product/users?${query}`, { token })
  },
  productUser: (token: string, userId: number) => request<ProductUserDetail>(`/product/users/${userId}`, { token }),
  productUserEvents: (token: string, userId: number, before?: number | null) =>
    request<ProductUserEvents>(`/product/users/${userId}/events?limit=100${before ? `&before=${before}` : ''}`, { token }),

  adminLogin: (login: string, password: string) =>
    request<TokenResponse>('/auth/admin/login', { method: 'POST', body: { login, password } }),
  adminLogout: (token: string) => request<void>('/auth/admin/logout', { method: 'POST', token }),
  catalog: (token: string) => request<Catalog>('/admin/catalog', { token }),
  createOverride: (token: string, body: OverrideInput) =>
    request<OverrideCreated>('/admin/overrides', { method: 'POST', body, token }),
  deleteOverride: (token: string, id: number, batch: boolean) =>
    request<{ deleted: number }>(`/admin/overrides/${id}${batch ? '?batch=true' : ''}`, { method: 'DELETE', token }),

  sendFeedback: (feedbackToken: string, body: FeedbackInput, token: string) =>
    request<{ id: number; kind_title: string }>('/feedback', { method: 'POST', body, feedbackToken, token }),
  myFeedback: (token: string) => request<MyFeedback[]>('/feedback/mine', { token }),

  setArchive: (token: string, path: string, id: number, archived: boolean) =>
    request<void>(`${path}/${id}/archive`, { method: 'PUT', body: { archived }, token }),
  feedbackFolders: (token: string, archived = false) =>
    request<FeedbackFolder[]>(`/admin/feedback/folders?archived=${archived}`, { token }),
  adminFeedback: (token: string, kind: string, status: string, limit: number, beforeId?: number, archived = false) => {
    const params = new URLSearchParams({ kind, limit: String(limit), archived: String(archived), ...(status ? { status } : {}) })
    if (beforeId !== undefined) params.set('before_id', String(beforeId))
    return request<AdminFeedback[]>(`/admin/feedback?${params}`, { token })
  },
  updateFeedback: (token: string, id: number, body: FeedbackUpdate) =>
    request<AdminFeedback>(`/admin/feedback/${id}`, { method: 'PATCH', body, token }),
  replyFeedback: (token: string, id: number, text: string, files: File[] = []) => {
    if (!files.length) return request<AdminFeedback>(`/admin/feedback/${id}/replies`, { method: 'POST', body: { text }, token })
    const body = new FormData()
    body.append('text', text)
    files.forEach((file) => body.append('files', file))
    return request<AdminFeedback>(`/admin/feedback/${id}/replies/files`, { method: 'POST', body, token })
  },
  /** Файл из ответа: студент — `/feedback/attachments/…`, админ — `/admin/feedback/attachments/…`. */
  downloadAttachment: (path: string, token: string, filename: string) => downloadFile(path, token, filename),
  feedbackRecipients: (token: string) => request<FeedbackRecipient[]>('/admin/feedback/recipients', { token }),
  updateRecipient: (token: string, id: number, body: RecipientUpdate) =>
    request<FeedbackRecipient>(`/admin/feedback/recipients/${id}`, { method: 'PATCH', body, token }),

  directions: () => request<Direction[]>('/directions'),
  pushConfig: () => request<{ public_key: string | null; fcm: boolean }>('/push/config'),
  subscribePush: (token: string, body: { platform?: 'web'; endpoint: string; keys: { p256dh: string; auth: string } } | { platform: 'fcm'; token: string }) =>
    request<{ id: number }>('/me/push-subscriptions', { method: 'POST', body, token }),
  unsubscribePush: (token: string, id: number) =>
    request<void>(`/me/push-subscriptions/${id}`, { method: 'DELETE', token }),

  moodleLogin: (username: string, password: string, device_key?: string) =>
    request<StudentTokenResponse>('/auth/moodle/login', { method: 'POST', body: { username, password, device_key } }),
  moodleForget: (token: string) =>
    request<{ status: string }>('/auth/moodle/forget', { method: 'POST', token }),
  studentRefresh: (token: string, active = false) =>
    request<StudentTokenResponse>('/auth/student/refresh', { method: 'POST', token, body: { active } }),
  me: (token: string) => request<StudentProfile & { unread_count: number }>('/me', { token }),
  sessionSchedule: (token: string) => request<Day[]>('/me/session-schedule', { token }),
  inbox: (token: string) => request<Inbox>('/me/messages', { token }),
  openMessage: (token: string, id: number) => request<InboxMessage>(`/me/messages/${id}`, { token }),
  acknowledgeMessage: (token: string, id: number) =>
    request<InboxMessage>(`/me/messages/${id}/acknowledge`, { method: 'POST', token }),

  students: (token: string, params: { q?: string; course?: number; level?: 'bachelor' | 'master'; group_id?: number }) => {
    const query = new URLSearchParams(
      Object.entries(params).filter(([, value]) => value !== undefined && value !== '').map(([key, value]) => [key, String(value)]),
    )
    return request<Student[]>(`/admin/messages/students?${query}`, { token })
  },
  adminMessages: (token: string, includeAutomatic = false) => request<AdminMessage[]>(
    '/admin/messages?include_automatic=' + includeAutomatic, { token },
  ),
  adminMessage: (token: string, id: number) => request<AdminMessageDetail>(`/admin/messages/${id}`, { token }),
  sendMessage: (token: string, body: MessageInput) =>
    request<AdminMessage>('/admin/messages', { method: 'POST', body, token }),
  remindMessage: (token: string, id: number) =>
    request<RemindOut>(`/admin/messages/${id}/remind`, { method: 'POST', token }),
  deleteMessage: (token: string, id: number) => request<void>(`/admin/messages/${id}`, { method: 'DELETE', token }),

  homework: (token: string, start?: string, end?: string) => {
    const params = new URLSearchParams()
    if (start) params.set('start', start)
    if (end) params.set('end', end)
    return request<HomeworkList>(`/me/homework${params.size ? `?${params}` : ''}`, { token })
  },
  createHomework: (token: string, body: HomeworkInput) =>
    request<GroupHomework>('/me/homework', { method: 'POST', body, token }),
  updateHomework: (token: string, id: number, body: HomeworkPatch) =>
    request<GroupHomework>(`/me/homework/${id}`, { method: 'PATCH', body, token }),
  completeHomework: (token: string, id: number, completed: boolean) =>
    request<GroupHomework>(`/me/homework/${id}/complete?completed=${completed}`, { method: 'POST', token }),
  homeworkEditors: (token: string, groupId: number) => request<GroupEditor[]>(`/admin/groups/${groupId}/editors`, { token }),
  assignHomeworkEditor: (token: string, groupId: number, userId: number, isPrimary: boolean) =>
    request<GroupEditor>(`/admin/groups/${groupId}/editors`, { method: 'POST', body: { user_id: userId, is_primary: isPrimary }, token }),
  removeHomeworkEditor: (token: string, groupId: number, userId: number) =>
    request<void>(`/admin/groups/${groupId}/editors/${userId}`, { method: 'DELETE', token }),
}
