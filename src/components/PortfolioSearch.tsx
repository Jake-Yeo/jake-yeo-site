import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { approvedExperiences } from '../experience';
import { portfolioProjects, skillGroups, projectId } from '../portfolioData';
import { Icon } from './Icon';

const sections = [
  ['About', 'Jake Yeo Vancouver BC software developer'],
  ['Experience', 'internships work'],
  ['Projects', 'archive'],
  ['Skills', skillGroups.flatMap(group => [...group.skills]).join(' ')],
  ['Education', 'B.Sc. Computer Science University of British Columbia UBC'],
  ['Contact', 'email LinkedIn GitHub jakeyeozh@gmail.com'],
];
const entries = [
  ...sections.map(([name, terms]) => ({ name, type: 'Section', terms, url: '/#' + name.toLowerCase() })),
  ...approvedExperiences.map(job => ({
    name: job.company, type: 'Case study', url: '/experience/' + job.slug,
    terms: [
      job.role, job.product, job.period, job.summary, ...job.highlights, ...job.technologies,
      ...job.layers.flatMap(layer => layer.technologies), ...job.features.map(feature => feature.title),
    ].join(' '),
  })),
  ...portfolioProjects.map(project => ({
    name: project.name, type: 'Project', url: '/#' + projectId(project),
    terms: [
      project.year, project.tagline, project.description, project.award, ...project.technologies,
      project.name === 'Sum-Up Sundae' ? 'nwHacks Hackathon' : '',
    ].join(' '),
  })),
];

const normalize = (str: string) => str.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

export default function PortfolioSearch() {
  const dialog = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const terms = normalize(query.trim()).split(/\s+/);
  const results = entries.filter(item => terms.every(term =>
    normalize([item.name, item.type, item.terms].join(' ')).includes(term)
  ));

  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 'k' || dialog.current?.closest('[inert]')) return;
      event.preventDefault();
      if (dialog.current?.open) dialog.current.close();
      else dialog.current?.showModal();
    };
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  }, []);

  return (
    <>
      <button className="nav__search" type="button" aria-label="Search portfolio" title="Search portfolio (⌘K or Ctrl+K)" onClick={() => dialog.current?.showModal()}>
        <Icon name="search" />
      </button>
      <dialog className="search" ref={dialog} aria-label="Search portfolio"
        onClose={() => { setQuery(''); setActive(0); }}
        onClick={(event) => { if (event.target === event.currentTarget) dialog.current?.close(); }}
      >
        <div className="search__bar">
          <Icon name="search" />
          <input type="search" aria-label="Search sections, projects and skills" placeholder="Search projects, work, skills…"
            value={query} autoComplete="off" onChange={event => { setQuery(event.target.value); setActive(0); }}
            role="combobox" aria-controls="search-results" aria-expanded="true" aria-activedescendant={results.length ? 'result-' + active : undefined}
            onKeyDown={event => {
              if (event.key === 'Escape') {
                event.preventDefault();
                dialog.current?.close();
                return;
              }
              if (!results.length) return;
              if (event.key === 'Enter') document.getElementById('result-' + active)?.click();
              if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
              event.preventDefault();
              const index = (active + (event.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length;
              setActive(index);
              document.getElementById('result-' + index)?.scrollIntoView({ block: 'nearest' });
            }}
          />
          <button type="button" aria-label="Close search" onClick={() => dialog.current?.close()}><Icon name="close" /></button>
        </div>
        <div className="search__results" role="listbox" id="search-results" aria-label="Results">
          {results.map((result, index) => (
            <Link key={result.url} to={result.url} role="option" tabIndex={-1}
              id={'result-' + index} aria-selected={index === active} onPointerMove={() => setActive(index)}
              onClick={() => dialog.current?.close()}>
              {result.name}<small>{result.type}</small><Icon name="arrow" />
            </Link>
          ))}
        </div>
        {!results.length && <p role="status">No matches. Try a company name or a skill.</p>}
      </dialog>
    </>
  );
}
