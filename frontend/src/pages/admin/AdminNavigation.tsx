import { adminGroups, type AdminSection } from './navigation'

export function AdminNavigation({ section, onNavigate }: {
  section: AdminSection
  onNavigate: (section: AdminSection) => void
}) {
  return (
    <nav className="admin-navigation" aria-label="Кабинет методиста">
      {adminGroups.map((group) => {
        const active = group.links.some((link) => link.view === section)
        const id = `admin-links-${group.links[0].view.split('/')[1]}`
        return (
          <div className="admin-nav-group" key={group.label}>
            <button type="button" className="admin-group-button" aria-expanded={active} aria-controls={id}
              onClick={() => { if (!active) onNavigate(group.links[0].view) }}>
              {group.label}
            </button>
            <ul id={id} className="admin-nav-links" hidden={!active}>
              {group.links.map(({ view, label }) => (
                <li key={view}>
                  <a href={`#/${view}`} aria-current={section === view ? 'page' : undefined}
                    onClick={(event) => {
                      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
                      event.preventDefault()
                      onNavigate(view)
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
