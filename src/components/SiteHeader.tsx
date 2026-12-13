import { useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { approvedExperiences } from '../experience';
import { Icon } from './Icon';
import { BackgroundToggle } from './BackgroundSwitcher';
import PortfolioSearch from './PortfolioSearch';

const sections = ['About', 'Experience', 'Projects', 'Skills', 'Education'];

const SiteHeader = () => {
  const { pathname } = useLocation();
  const [open, setOpen] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const [section, setSection] = useState('About');
  const active = pathname === '/' ? section : pathname.startsWith('/experience/') ? 'Experience' : '';

  useEffect(() => {
    if (pathname !== '/') return;
    const targets = [...sections, 'Contact'].map(label => ({
      label, el: document.getElementById(label.toLowerCase()),
    }));
    const track = () => {
      const current = targets.filter(({ el }) => el && el.getBoundingClientRect().top <= window.innerHeight * 0.32);
      setSection(current[current.length - 1]?.label || 'About');
    };
    track();
    window.addEventListener('scroll', track, { passive: true });
    return () => window.removeEventListener('scroll', track);
  }, [pathname]);

  useEffect(() => {
    if (!open) return;
    const dismiss = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
        toggle.current?.focus();
      }
    };
    const outside = (event: Event) => {
      if (!(event.target as Element).closest('.nav__mobile, .nav__toggle')) setOpen(false);
    };
    document.addEventListener('keydown', dismiss);
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    return () => {
      document.removeEventListener('keydown', dismiss);
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
    };
  }, [open]);

  const links = (mobile: boolean) => sections.map(label => (
    <div key={label}>
      <Link to={'/#' + label.toLowerCase()} aria-current={active === label ? 'location' : undefined}>{label}</Link>
      {mobile && label === 'Experience' && approvedExperiences.map(job => (
        <Link className="nav__sub" key={job.slug} to={'/experience/' + job.slug}>{job.company}</Link>
      ))}
    </div>
  ));

  return (
    <header className="nav">
      <div className="container nav__inner">
        <Link className="nav__brand" to="/#about" aria-label="Jake Yeo homepage">
          <img src="/pics/jake-portrait.jpg" alt="" width="40" height="40" />
          Jake Yeo
        </Link>
        <nav className="nav__links" aria-label="Primary navigation">{links(false)}</nav>
        <div className="nav__actions">
          <BackgroundToggle />
          <PortfolioSearch />
          <Link className="nav__contact" to="/#contact">Contact <Icon name="external" /></Link>
          <button className="nav__toggle" type="button" ref={toggle} aria-expanded={open} aria-controls="mobile-menu"
            aria-label={open ? 'Close menu' : 'Open menu'} onClick={() => setOpen(!open)}>
            <Icon name={open ? 'close' : 'menu'} />
          </button>
        </div>
      </div>
      <nav className="nav__mobile" id="mobile-menu" hidden={!open} aria-label="Mobile navigation" onClick={() => setOpen(false)}>
        {links(true)}
        <Link to="/#contact">Contact</Link>
        <a className="nav__sub" href="mailto:jakeyeozh@gmail.com">Email Jake <Icon name="external" /></a>
      </nav>
    </header>
  );
};

export default SiteHeader;
