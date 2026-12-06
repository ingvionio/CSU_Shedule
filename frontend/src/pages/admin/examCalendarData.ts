import type { ExamEvent, Group } from '../../api/types'

export const emptyExamFilters = { course: '', direction: '', groupId: '', kind: '', type: '', text: '' }
export type ExamFilters = typeof emptyExamFilters

type CalendarGroup = Pick<Group, 'id' | 'name' | 'course' | 'direction'> & { display_name?: string }

const universityDate = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Yekaterinburg', year: 'numeric', month: '2-digit', day: '2-digit',
})

export function examToday() {
  return universityDate.format(new Date())
}

export function examDate(value: string) {
  return new Date(value + 'T12:00:00Z')
}

export function changeExamMonth(month: string, offset: number) {
  const date = examDate(month + '-01')
  date.setUTCMonth(date.getUTCMonth() + offset)
  return date.toISOString().slice(0, 7)
}

export function examMonthDays(month: string) {
  const start = examDate(month + '-01')
  const blanks = (start.getUTCDay() + 6) % 7
  start.setUTCMonth(start.getUTCMonth() + 1, 0)
  return [
    ...Array<null>(blanks).fill(null),
    ...Array.from({ length: start.getUTCDate() }, (_, index) => `${month}-${String(index + 1).padStart(2, '0')}`),
  ]
}

export function examCatalog(groups: Group[], events: ExamEvent[]) {
  const catalog = new Map<number, CalendarGroup>(groups.map((group) => [group.id, group]))
  for (const event of events) {
    for (const group of event.groups) {
      if (!catalog.has(group.id)) catalog.set(group.id, { ...group, direction: null })
    }
  }
  return [...catalog.values()]
}

export function groupsByCourse(groups: CalendarGroup[], course: string) {
  return groups.filter((group) => !course || String(group.course) === course)
}

export function groupsByDirection(groups: CalendarGroup[], direction: string) {
  return groups.filter((group) => !direction || group.direction === direction)
}

export function examsByDay(events: ExamEvent[], groups: CalendarGroup[], filters: ExamFilters) {
  const groupIds = new Set(groupsByDirection(groupsByCourse(groups, filters.course), filters.direction)
    .filter((group) => !filters.groupId || String(group.id) === filters.groupId)
    .map((group) => group.id))
  const filterGroups = filters.course || filters.direction || filters.groupId
  const search = filters.text.trim().toLocaleLowerCase('ru')
  const days = new Map<string, ExamEvent[]>()
  for (const event of events) {
    if (filters.kind && event.kind !== filters.kind) continue
    if (filters.type && (event.event_type ?? 'unspecified') !== filters.type) continue
    if (filterGroups && !event.groups.some((group) => groupIds.has(group.id))) continue
    if (search && ![event.subject, event.teacher, event.room, ...event.groups.map((group) => group.name)]
      .some((value) => value?.toLocaleLowerCase('ru').includes(search))) continue
    const day = days.get(event.date) ?? []
    day.push(event)
    days.set(event.date, day)
  }
  return days
}

export function nearestExamDay(days: Map<string, ExamEvent[]>, date: string) {
  const dates = [...days.keys()]
  return dates.find((day) => day >= date) ?? dates[dates.length - 1]
}

const compareText = new Intl.Collator('ru', { numeric: true, sensitivity: 'base' }).compare

export const examSortLabels = {
  time: 'По времени',
  subject: 'По дисциплине',
  group: 'По курсу и группе',
  type: 'По типу события',
} as const

export type ExamSort = keyof typeof examSortLabels

const sortGroup = (event: ExamEvent) => event.groups.reduce(
  (first, group) => !first || group.course < first.course ||
    (group.course === first.course && compareText(group.name, first.name) < 0) ? group : first,
  undefined as ExamEvent['groups'][number] | undefined,
)

export function sortExamEvents(events: ExamEvent[], sort: ExamSort, typeLabel: (event: ExamEvent) => string) {
  if (sort === 'time') return events
  const compareGroup = (a: ExamEvent, b: ExamEvent) => {
    const first = sortGroup(a)
    const second = sortGroup(b)
    if (!first || !second) return Number(!first) - Number(!second)
    return first.course - second.course || compareText(first.name, second.name)
  }
  const comparators = {
    subject: (a: ExamEvent, b: ExamEvent) => compareText(a.subject, b.subject),
    group: compareGroup,
    type: (a: ExamEvent, b: ExamEvent) => compareText(typeLabel(a), typeLabel(b)),
  }
  return [...events].sort(comparators[sort])
}
