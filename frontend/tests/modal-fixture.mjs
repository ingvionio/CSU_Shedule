import { createElement } from 'react'

// В статическом тесте проверяется содержимое. Поведение диалога проверяется в браузере.
export const modalFixture = {
  Modal({ title, description, children, actions }) {
    return createElement('section', { role: 'dialog', 'aria-label': title },
      createElement('h2', null, title), description, children, actions)
  },
  useConfirmation() {
    return { confirm: () => {}, confirmation: null }
  },
}

export const messageBodyFixture = {
  MessageBody: ({ item }) => createElement('p', null, item.body),
  messagePreview: ({ body }) => body,
}
