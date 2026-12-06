import { useEffect, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { adminGroups, type AdminSection } from './navigation'

function groupFor(section: AdminSection) {
  return adminGroups.find((group) => group.links.some((link) => link.view === section))?.links[0].view
}

export function AdminNavigation({ section, onNavigate }: {
  section: AdminSection
  onNavigate: (section: AdminSection) => void
}) {
  const activeGroup = groupFor(section)
  const [expanded, setExpanded] = useState(() => new Set([activeGroup]))
  useEffect(() => {
    setExpanded((previous) => previous.has(activeGroup) ? previous : new Set([...previous, activeGroup]))
  }, [section, activeGroup])

  return (
    <nav className="admin-navigation" aria-label="Кабинет методиста">
      {adminGroups.map((group) => {
        const key = group.links[0].view
        const open = expanded.has(key)
        const id = `admin-links-${key.split('/')[1]}`
        return (
          <div className="admin-nav-group" key={key}>
            <button type="button" className="admin-group-button" aria-expanded={open} aria-controls={id}
              data-current={key === activeGroup || undefined} onClick={() => setExpanded((previous) => {
                const next = new Set(previous)
                if (next.has(key)) next.delete(key)
                else next.add(key)
                return next
              })}>
              {group.label}
              <ChevronDown size={16} aria-hidden="true" />
            </button>
            <ul id={id} className="admin-nav-links" hidden={!open}>
              {group.links.map(({ view, label }) => (
                <li key={view}>
                  <a href={`#/${view}`} aria-current={section === view ? 'page' : undefined}
                    onClick={(event) => {
                      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
                      event.preventDefault()
                      if (section !== view) onNavigate(view)
                    }}>{label}</a>
                </li>
              ))}
            </ul>
          </div>
        )
      })}
    </nav>
  )
}
