import { Link, NavLink, Navigate, Route, Routes, useLocation } from 'react-router-dom';

const destinations = [
  { to: '/conversations', label: 'Conversations', icon: '◉' },
  { to: '/contacts', label: 'Contacts', icon: '◎' },
  { to: '/calls', label: 'Calls', icon: '↗' },
  { to: '/settings', label: 'Settings', icon: '⚙' },
  { to: '/research', label: 'Research', icon: '⌁' },
];

const pageCopy: Record<string, { title: string; description: string }> = {
  conversations: { title: 'Conversations', description: 'A home for paired conversations and voice messages.' },
  contacts: { title: 'Contacts', description: 'Manage paired people and invitation codes.' },
  calls: { title: 'Calls', description: 'Review recent call activity on this device.' },
  settings: { title: 'Settings', description: 'Audio and application preferences.' },
  research: { title: 'Research workspace', description: 'Policies, measurements and experiments stay in their own workspace.' },
};

function DestinationPreview() {
  const location = useLocation();
  const active = location.pathname.split('/').filter(Boolean).at(-1) || 'conversations';
  const copy = pageCopy[active] || pageCopy.conversations;

  return (
    <section className="preview" aria-labelledby="page-title">
      <p className="eyebrow">Phase 1 · Foundation preview</p>
      <h1 id="page-title">{copy.title}</h1>
      <p className="lede">{copy.description}</p>
      <div className="notice" role="status">
        <span className="notice-mark" aria-hidden="true">i</span>
        <div>
          <strong>This preview is not connected to calls or contacts yet.</strong>
          <p>The existing AVCP application remains available at the home address. This foundation lets us validate the build, routes and responsive shell before migrating product behavior.</p>
        </div>
      </div>
      <div className="preview-grid" aria-label="Foundation principles">
        <article className="principle"><span>01</span><h2>Keep calls alive</h2><p>The future call service will outlive route changes and own all media resources.</p></article>
        <article className="principle"><span>02</span><h2>Show true status</h2><p>Call state, media health, recording and delivery will have distinct states.</p></article>
        <article className="principle"><span>03</span><h2>Keep research intact</h2><p>Research tools remain available in a dedicated workspace during migration.</p></article>
      </div>
    </section>
  );
}

function Navigation({ mobile = false }: { mobile?: boolean }) {
  return (
    <nav className={mobile ? 'mobile-nav' : 'side-nav'} aria-label={mobile ? 'Primary navigation' : 'Main navigation'}>
      {destinations.map((item) => (
        <NavLink key={item.to} to={item.to} className={({ isActive }) => `nav-link${isActive ? ' is-active' : ''}`}>
          <span className="nav-icon" aria-hidden="true">{item.icon}</span>
          <span>{item.label}</span>
        </NavLink>
      ))}
    </nav>
  );
}

export function App() {
  return (
    <div className="app-shell">
      <aside className="rail">
        <Link className="brand" to="/conversations" aria-label="AVCP foundation preview home">
          <span className="brand-mark" aria-hidden="true">◖</span><span>AVCP</span>
        </Link>
        <Navigation />
        <div className="rail-foot"><span className="preview-dot" />Foundation preview</div>
      </aside>
      <div className="app-main">
        <header className="topbar">
          <div className="mobile-brand"><span className="brand-mark" aria-hidden="true">◖</span> AVCP</div>
          <span className="topbar-context">Communication, kept together</span>
          <a className="legacy-link" href="/">Open current app <span aria-hidden="true">↗</span></a>
        </header>
        <main className="page-content"><Routes>
          <Route path="/" element={<Navigate to="/conversations" replace />} />
          <Route path="*" element={<DestinationPreview />} />
        </Routes></main>
        <Navigation mobile />
      </div>
    </div>
  );
}
