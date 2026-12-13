import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import Gallery from '../components/Gallery';
import { Icon } from '../components/Icon';
import SiteHeader from '../components/SiteHeader';
import TechIcon from '../components/TechIcon';
import { approvedExperiences } from '../experience';
import { portfolioProjects, projectId, skillGroups, type PortfolioProject } from '../portfolioData';

const vancouver = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Vancouver', hour: 'numeric', minute: '2-digit',
});

const LocalTime = () => {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 10000);
    return () => window.clearInterval(timer);
  }, []);
  return <time dateTime={now.toISOString()}>{vancouver.format(now)}</time>;
};

const Socials = () => (
  <div className="socials">
    <a href="https://github.com/Jake-Yeo" target="_blank" rel="noopener noreferrer" aria-label="GitHub"><Icon name="github" />GitHub</a>
    <a href="https://ca.linkedin.com/in/jake-yeo" target="_blank" rel="noopener noreferrer" aria-label="LinkedIn"><Icon name="linkedin" />LinkedIn</a>
    <a href="mailto:jakeyeozh@gmail.com" aria-label="Email me at jakeyeozh@gmail.com"><Icon name="mail" />Email me</a>
  </div>
);

export const Footer = () => (
  <>
    <section className="contact section" id="contact" aria-labelledby="contact-title">
      <div className="container contact__inner">
        <img className="contact__portrait" src="/pics/jakePhotoWithBg.JPG" alt="Portrait of Jake Yeo" loading="lazy" decoding="async" />
        <div>
          <p className="eyebrow">Contact</p>
          <h2 className="contact__title" id="contact-title">Want to talk about software?</h2>
          <p className="contact__lede">Email me about a role, a project, or anything on this site.</p>
          <div className="contact__actions">
            <a className="btn btn-primary" href="mailto:jakeyeozh@gmail.com">jakeyeozh@gmail.com <Icon name="external" /></a>
            <a className="btn btn-ghost" href="https://ca.linkedin.com/in/jake-yeo" target="_blank" rel="noopener noreferrer">Open LinkedIn <Icon name="external" /></a>
          </div>
        </div>
      </div>
    </section>
    <footer className="container footer__bar">
      <p>© {new Date().getFullYear()} Jake Yeo. Portfolio built in React and TypeScript.</p>
      <Socials />
      <a href="#main" aria-label="Back to top"><Icon name="up" /></a>
    </footer>
  </>
);

const Hero = () => (
  <section className="hero container" id="about" aria-labelledby="hero-title">
    <div className="hero__inner">
      <div className="hero__copy">
        <div className="hero__details">
          <Icon name="pin" />Vancouver, BC <span aria-hidden="true" /> <LocalTime />
        </div>
        <h1 className="hero__name" id="hero-title">Jake Yeo<span className="hero__period" aria-hidden="true" /></h1>
        <p className="hero__title"><strong>Software developer</strong> building useful systems end to end.</p>
        <p className="hero__intro">I study Computer Science at UBC and build reliable software across web interfaces, APIs, cloud infrastructure, and data systems.</p>
        <div className="hero__actions">
          <a className="btn btn-primary" href="#experience">View experience <Icon name="down" /></a>
          <a className="btn btn-ghost" href="#projects">Browse projects <Icon name="arrow" /></a>
        </div>
        <Socials />
      </div>
    </div>
    <div className="highlights">
      <Link to="/experience/ubc-faculty-of-medicine">
        <Icon name="briefcase" />
        <div><span>Recent role</span>Software Developer Intern, UBC Faculty of Medicine</div>
        <Icon name="arrow" />
      </Link>
      <a href="#sum-up-sundae">
        <Icon name="trophy" />
        <div><span>Hackathon</span>nwHacks 2025 Sponsor Prize</div>
        <Icon name="down" />
      </a>
    </div>
  </section>
);

const Stack = ({ label, items }: { label: string; items: readonly string[] }) => (
  <ul className="stack" aria-label={label}>
    {items.map(technology => <li className="chip" key={technology}>{technology}</li>)}
  </ul>
);

const Experience = () => (
  <section className="section container" id="experience" aria-labelledby="experience-title">
    <header className="section-head">
      <p className="eyebrow">Professional work</p>
      <h2 className="section-title" id="experience-title">Experience</h2>
      <p className="section-lede">Two internships spanning product interfaces, APIs, document generation, media processing, and AWS infrastructure.</p>
    </header>
    <div aria-label="Experience case studies" role="group">
      {approvedExperiences.map(job => (
        <article className="experience__row" key={job.slug}>
          <div>
            <p className="experience__period">{job.period}</p>
            <h3><a href={job.companyUrl} target="_blank" rel="noopener noreferrer">{job.company} <Icon name="external" /></a></h3>
            <p className="experience__role">{job.role}</p>
            <div className="experience__meta">
              <p><Icon name="pin" /> {job.location}</p>
              <p>{job.product}</p>
            </div>
          </div>
          <div>
            <p className="experience__summary">{job.summary}</p>
            <ul className="experience__highlights">{job.highlights.map(item => <li key={item}>{item}</li>)}</ul>
            <Stack label={job.company + ' technologies'} items={job.technologies} />
            <Link className="text-link" to={'/experience/' + job.slug} aria-label={'Read case study for ' + job.company}>
              Read case study <Icon name="arrow" />
            </Link>
          </div>
        </article>
      ))}
    </div>
  </section>
);

const Projects = ({ open }: { open: (project: PortfolioProject, trigger: HTMLElement) => void }) => (
  <section className="section container" id="projects" aria-labelledby="projects-title">
    <header className="section-head">
      <p className="eyebrow">Project archive</p>
      <h2 className="section-title" id="projects-title">Selected projects</h2>
      <p className="section-lede">Hackathon, course, and independent builds, with screenshots from each product.</p>
    </header>
    <nav className="projects__index" aria-label="Project index">
      {portfolioProjects.map(project => <a key={project.name} href={'#' + projectId(project)}>{project.name}</a>)}
    </nav>
    {portfolioProjects.map(project => (
      <article className="project" key={project.name} id={projectId(project)}>
        <button type="button" className="project__cover card" aria-label={`Browse ${project.name} images, ${project.images.length} images`} onClick={e => open(project, e.currentTarget)}>
          <img src={project.images[0]} alt="" loading="lazy" decoding="async" />
          <span>{project.images.length} images <Icon name="expand" /></span>
        </button>
        <div className="project__body">
          <div className="project__meta">
            <span>{project.year}</span>
            {project.award && <span><Icon name="trophy" />{project.award}</span>}
          </div>
          <h3>{project.name}</h3>
          <p className="project__tagline">{project.tagline}</p>
          <p className="project__description">{project.description}</p>
          <Stack label={project.name + ' technology stack'} items={project.technologies} />
          <div className="project__links">
            {project.links.map(link => (
              <a className="text-link" key={link.label} href={link.href} target="_blank" rel="noopener noreferrer">
                {link.label === 'Live site' ? 'Open app' : link.label === 'Source' ? 'Code' : link.label} <Icon name="external" />
              </a>
            ))}
            <button type="button" className="text-link" onClick={e => open(project, e.currentTarget)}>Browse images <Icon name="arrow" /></button>
          </div>
        </div>
      </article>
    ))}
    <div className="projects__more">
      <span>The rest of my code is on GitHub.</span>
      <a className="text-link" href="https://github.com/Jake-Yeo" target="_blank" rel="noopener noreferrer">Open GitHub profile <Icon name="external" /></a>
    </div>
  </section>
);

const Skills = () => (
  <section className="section container" id="skills" aria-labelledby="skills-title">
    <header className="section-head">
      <p className="eyebrow">Working set</p>
      <h2 className="section-title" id="skills-title">Tools I use</h2>
      <p className="section-lede">Languages, frameworks, platforms, and tools I have used to ship the work on this site.</p>
    </header>
    {skillGroups.map(group => (
      <article className="skills__band-row" key={group.title}>
        <div><h3>{group.title}</h3><p>{group.blurb}</p></div>
        <ul className="skills__list">
          {group.skills.map(skill => <li className="skills__chip" key={skill}><TechIcon skill={skill} />{skill}</li>)}
        </ul>
      </article>
    ))}
  </section>
);

const HomePage = () => {
  const [galleryProject, setGalleryProject] = useState<PortfolioProject | null>(null);
  const galleryTriggerRef = useRef<HTMLElement | null>(null);
  const openGallery = (project: PortfolioProject, trigger: HTMLElement) => {
    galleryTriggerRef.current = trigger;
    setGalleryProject(project);
  };
  const closeGallery = useCallback(() => setGalleryProject(null), []);

  useEffect(() => {
    document.title = 'Jake Yeo — Software Developer';
  }, []);

  return (
    <div className="home-page">
      <a className="skip-link" href="#main" onClick={() => document.getElementById('main')?.focus()}>Skip to main content</a>
      <SiteHeader />
      <main id="main" tabIndex={-1}>
        <Hero />
        <Experience />
        <Projects open={openGallery} />
        <Skills />
        <section className="education section container" id="education" aria-labelledby="education-title">
          <div><p className="eyebrow">Formal education</p><h2 id="education-title">B.Sc. Computer Science</h2></div>
          <div><p>The University of British Columbia</p><span>Vancouver, BC</span></div>
        </section>
      </main>
      <Footer />
      {galleryProject && <Gallery project={galleryProject.name} images={galleryProject.images} onClose={closeGallery} returnFocusTo={galleryTriggerRef.current} />}
    </div>
  );
};

export default HomePage;
