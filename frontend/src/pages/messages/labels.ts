import type { Importance, MessageTargetType } from '../../types'

export const IMPORTANCE_TITLES: Record<Importance, string> = {
  low: 'Для сведения',
  normal: 'Обычное',
  high: 'Важное',
}

export const IMPORTANCE_HINTS: Record<Importance, string> = {
  low: 'Сообщение появится в приложении без уведомления на устройстве.',
  normal: 'Студенты получат уведомление на устройстве. Подтверждение не требуется.',
  high: 'Студенты получат уведомление и смогут подтвердить прочтение кнопкой «Ознакомлен».',
}

export const TARGET_TITLES: Record<MessageTargetType, string> = {
  all: 'Всем',
  course: 'Курсу',
  direction: 'Потоку',
  group: 'Группам',
  students: 'Студентам',
}

export function messageDate(value: string): string {
  return new Date(value).toLocaleString('ru-RU', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })
}

export function messageTitle({ title, link, created_by }: { title: string; link?: string | null; created_by?: string | null }): string {
  if (link === 'feedback/mine' || created_by === 'system') {
    return title.replace(/^(Ответ на (?:обращение|заявку на справку)) №\d+$/, '$1')
  }
  return title
}
