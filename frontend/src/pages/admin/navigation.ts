export const adminGroups = [
  {
    label: 'Учебный процесс',
    links: [
      { view: 'admin/schedule', label: 'Расписание' },
      { view: 'admin/exams', label: 'Сессия' },
      { view: 'admin/imports', label: 'Импорт расписания' },
      { view: 'admin/homework', label: 'Редакторы домашки' },
    ],
  },
  {
    label: 'Сообщения студентам',
    links: [
      { view: 'admin/messages', label: 'История сообщений' },
      { view: 'admin/messages/new', label: 'Новая рассылка' },
    ],
  },
  {
    label: 'Обращения и справки',
    links: [
      { view: 'admin/feedback', label: 'Обращения студентов' },
      { view: 'admin/feedback/certificates', label: 'Заказы справок' },
      { view: 'admin/feedback/recipients', label: 'Настройки адресатов' },
    ],
  },
] as const

export type AdminSection = typeof adminGroups[number]['links'][number]['view']

export function isAdminSection(view: string): view is AdminSection {
  return adminGroups.some((group) => group.links.some((link) => link.view === view))
}
