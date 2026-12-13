import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import App from './App';

const renderAt = (path: string) => {
  window.history.pushState({}, '', path);
  return render(<App />);
};

const bannedPresentationPhrases = [
  'Hi, I’m Jake',
  'Where I’ve worked',
  'Selected work',
  'Let’s build something together',
  'On this page',
  ['By the', 'numbers'].join(' '),
  'Work I’m proudest of',
  'What went out the door',
  'What I built it with',
  'Things I learned',
  'milestone by milestone',
  'Frameworks & libraries',
  'Tools & platforms',
  'Front end',
  'Skip to content',
];

const expectReferencePhrasesAbsent = () => {
  const bodyText = document.body.textContent?.toLocaleLowerCase() || '';
  bannedPresentationPhrases.forEach((phrase) => {
    expect(bodyText).not.toContain(phrase.toLocaleLowerCase());
  });
};

describe('portfolio routes and interactions', () => {
  it('opens with Jake’s name, local time, and direct hero copy', () => {
    const { container } = renderAt('/');
    expect(screen.getByRole('main')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /skip to main content/i })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Jake Yeo', level: 1 })).toBeInTheDocument();
    expect(screen.getByText(/i study computer science at ubc/i)).toBeInTheDocument();

    const hero = container.querySelector('.hero')!;
    // The fluid reads text nodes even when CSS clips them inside the dot.
    expect(hero.querySelector('.hero__period')).toBeEmptyDOMElement();
    expect(hero).toHaveTextContent('Software developer building useful systems end to end.');
    expect(hero).toHaveTextContent('Vancouver, BC');
    expect(hero.querySelector('time')).toHaveAttribute('datetime');
    expect(hero.querySelector('[href="mailto:jakeyeozh@gmail.com"]')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /recent role/i })).toHaveAttribute('href', '/experience/ubc-faculty-of-medicine');
    expect(screen.getByRole('link', { name: /nwhacks 2025/i })).toHaveAttribute('href', '#sum-up-sundae');
    expect(screen.getByRole('link', { name: /view experience/i })).toHaveAttribute('href', '#experience');
    expect(screen.getByRole('link', { name: /browse projects/i })).toHaveAttribute('href', '#projects');
    expectReferencePhrasesAbsent();
  });

  it('links the main sections, both case studies and each project', () => {
    const { container } = renderAt('/');
    const primary = screen.getByRole('navigation', { name: 'Primary navigation' });
    const primaryLinks = within(primary).getAllByRole('link');
    expect(primaryLinks.map(a => a.getAttribute('href'))).toEqual(['/#about', '/#experience', '/#projects', '/#skills', '/#education']);
    const index = screen.getByRole('navigation', { name: 'Project index' });
    const projectsLinks = within(index).getAllByRole('link');
    expect(projectsLinks).toHaveLength(6);
    projectsLinks.forEach(link => {
      const target = document.getElementById(link.getAttribute('href')!.slice(1));
      expect(target?.querySelector('h3')).toHaveTextContent(link.textContent!);
    });
    const caseStudies = screen.getByLabelText(/experience case studies/i);
    const caseStudyLinks = within(caseStudies).getAllByRole('link', { name: /read case study/i });
    expect(caseStudyLinks).toHaveLength(2);
    expect(caseStudyLinks[0]).toHaveAttribute('href', '/experience/ubc-faculty-of-medicine');
    expect(caseStudyLinks[1]).toHaveAttribute('href', '/experience/invoke-media');
    expect(container.querySelectorAll('.experience__row')).toHaveLength(2);
    expect(container.querySelectorAll('.skills__band-row')).toHaveLength(3);
    expect(container.querySelectorAll('.project')).toHaveLength(6);
    expect(screen.getByRole('heading', { name: 'Sandscript', exact: true })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Application building blocks' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Infrastructure and workflow' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Sum-Up Sundae', exact: true })).toBeInTheDocument();

    const projects = container.querySelector('#projects');
    const education = container.querySelector('#education');
    expect(projects && education && projects.compareDocumentPosition(education) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('renders a structurally distinct experience case study', () => {
    const { container } = renderAt('/experience/invoke-media');
    const heading = screen.getByRole('heading', { name: /web developer intern at invoke media/i, level: 1 });
    expect(heading).toHaveFocus();
    expect(screen.getByRole('link', { name: /all experience/i })).toHaveAttribute('href', '/#experience');

    const sectionNav = screen.getByRole('navigation', { name: /case study sections/i });
    const sectionLinks = within(sectionNav).getAllByRole('link');
    expect(sectionLinks.map((link) => link.textContent?.trim())).toEqual(['Core work', 'Progression', 'Takeaways']);
    expect(sectionLinks.map((link) => link.getAttribute('href'))).toEqual(['#story-work', '#story-progression', '#story-takeaways']);

    const workbench = container.querySelector('.story-workbench');
    expect(workbench?.querySelector('.story-narrative')).toBeInTheDocument();
    expect(workbench?.querySelector('.story-stack-panel')).toBeInTheDocument();
    expect(container.querySelector('.story-toc')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /core systems/i })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /supporting releases/i })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /the stack/i })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Client interfaces' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /how the work progressed/i })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /engineering takeaways/i })).toBeInTheDocument();
    expect(document.title).toBe('Web Developer Intern at Invoke Media — Jake Yeo');
    expectReferencePhrasesAbsent();
  });

  it('omits the standalone metric strip while retaining supported UBC scope facts', () => {
    renderAt('/experience/ubc-faculty-of-medicine');
    expect(screen.getByRole('heading', { name: /software developer intern at ubc faculty of medicine/i, level: 1 })).toBeInTheDocument();
    expect(screen.queryByText('353')).not.toBeInTheDocument();
    expect(screen.queryByText(/non-merge commits/i)).not.toBeInTheDocument();
    expect(screen.getByText(/20–50-page academic documents/i)).toBeInTheDocument();
    expect(screen.getByText(/three-developer team/i)).toBeInTheDocument();
    expectReferencePhrasesAbsent();
  });

  it('keeps every branded skill icon and uses the rectangular portrait asset', () => {
    const { container } = renderAt('/');
    const skillChips = container.querySelectorAll('#skills .skills__chip');
    expect(skillChips).toHaveLength(27);
    skillChips.forEach((chip) => {
      expect(chip.querySelector('.tech-logo')).toBeInTheDocument();
    });
    const portrait = screen.getByRole('img', { name: 'Portrait of Jake Yeo' });
    expect(portrait).toBeInTheDocument();
    expect(portrait).toHaveAttribute('src', '/pics/jakePhotoWithBg.JPG');
  });

  it('opens, traps focus within, navigates, and closes the project image viewer', async () => {
    renderAt('/');
    const opener = screen.getByRole('button', { name: /browse sum-up sundae images/i });
    fireEvent.click(opener);
    const dialog = screen.getByRole('dialog', { name: /sum-up sundae/i });
    const main = document.querySelector('main');
    expect(main).toHaveAttribute('inert');
    expect(main).toHaveAttribute('aria-hidden', 'true');
    fireEvent.keyDown(dialog, { key: 'Tab', shiftKey: true });
    expect(within(dialog).getByRole('button', { name: /show image 4/i })).toHaveFocus();
    expect(within(dialog).getByText('1 / 4')).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: /next image/i }));
    expect(within(dialog).getByText('2 / 4')).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: /close image viewer/i }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(main).not.toHaveAttribute('inert');
    await waitFor(() => expect(opener).toHaveFocus());
  });

  it('exposes both case studies in the mobile menu and supports skip navigation', () => {
    renderAt('/');
    const toggle = screen.getByRole('button', { name: /open menu/i });
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const mobile = screen.getByRole('navigation', { name: /mobile navigation/i });
    expect(within(mobile).getByRole('link', { name: /ubc faculty of medicine/i })).toHaveAttribute('href', '/experience/ubc-faculty-of-medicine');
    expect(within(mobile).getByRole('link', { name: /^invoke media$/i })).toHaveAttribute('href', '/experience/invoke-media');
    fireEvent.click(screen.getByRole('link', { name: /skip to main content/i }));
    expect(screen.getByRole('main')).toHaveFocus();
  });

  it('swipes through screenshots and wraps without interfering with vertical gestures', () => {
    renderAt('/');
    fireEvent.click(screen.getByRole('button', { name: /browse sandscript images/i }));
    const dialog = screen.getByRole('dialog');
    const stage = within(dialog).getByRole('img', { name: /sandscript screenshot/i });
    const swipe = (x: number, y: number) => {
      fireEvent.touchStart(stage, { touches: [{ clientX: 150, clientY: 150 }] });
      fireEvent.touchEnd(stage, { changedTouches: [{ clientX: x, clientY: y }] });
    };
    swipe(60, 280);
    expect(stage).toHaveAccessibleName(/1 of 4/);
    swipe(270, 150);
    expect(stage).toHaveAccessibleName(/4 of 4/);
    swipe(40, 150);
    expect(stage).toHaveAccessibleName(/1 of 4/);
  });

  it('searches technologies and opens a matching case study with the keyboard', () => {
    const showModal = jest.fn(function(this: HTMLDialogElement) { this.open = true; });
    const close = jest.fn(function(this: HTMLDialogElement) { this.open = false; });
    renderAt('/');
    const dialog = document.querySelector('dialog')!;
    Object.assign(dialog, { showModal, close });
    fireEvent.keyDown(window, { key: 'k', metaKey: true });
    expect(showModal).toHaveBeenCalled();
    const field = within(dialog).getByRole('combobox');
    fireEvent.change(field, { target: { value: 'zen cafe' } });
    expect(within(dialog).getByRole('option')).toHaveTextContent('Zen Café');
    fireEvent.change(field, { target: { value: 'multipart' } });
    expect(within(dialog).getByRole('option')).toHaveTextContent('Invoke Media');
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(close).toHaveBeenCalled();
    expect(window.location.pathname).toBe('/experience/invoke-media');
  });

  it('allocates only the selected background on load and skips both canvases when off', () => {
    for (const mode of ['off', 'ripples', 'smoke']) {
      window.localStorage.setItem('jy-background', mode);
      const { container, unmount } = renderAt('/');
      expect(container.querySelectorAll('canvas')).toHaveLength(mode === 'off' ? 0 : 1);
      if (mode === 'smoke') expect(container.querySelector('.fluid-smoke')).toBeInTheDocument();
      if (mode === 'ripples') expect(container.querySelector('.sand-field')).toBeInTheDocument();
      unmount();
    }
    window.localStorage.removeItem('jy-background');
  });

  it('cycles the background between smoke, ripples and off and remembers the choice', () => {
    window.localStorage.removeItem('jy-background');
    renderAt('/');
    const toggle = screen.getByRole('button', { name: /^background: smoke/i });
    fireEvent.click(toggle);
    expect(toggle).toHaveAccessibleName(/^background: ripples/i);
    expect(document.documentElement.dataset.background).toBe('ripples');
    expect(window.localStorage.getItem('jy-background')).toBe('ripples');
    fireEvent.click(toggle);
    expect(document.documentElement.dataset.background).toBe('off');
    fireEvent.click(toggle);
    expect(document.documentElement.dataset.background).toBe('smoke');
  });

  it('redirects the experience index to the home experience anchor', async () => {
    renderAt('/experience');
    await waitFor(() => {
      expect(window.location.pathname).toBe('/');
      expect(window.location.hash).toBe('#experience');
    });
  });

  it('renders rewritten unknown-route states', () => {
    renderAt('/not-a-route');
    expect(screen.getByRole('heading', { name: /nothing at this url/i })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /go to the home page/i })).toHaveAttribute('href', '/');
    expect(screen.queryByText(/page not found/i)).not.toBeInTheDocument();
  });
});
