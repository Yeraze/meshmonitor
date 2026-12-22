/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, fireEvent } from '@testing-library/react';
import SectionNav from './SectionNav';

/**
 * Regression for the standalone settings page where NO section-nav button
 * scrolled. `<body>` computes to overflow-y:auto but isn't the scroller (it's
 * as tall as its content — the window scrolls). SectionNav used to pick the
 * first overflow:auto ancestor (body) and call body.scrollBy(), a no-op.
 *
 * jsdom doesn't lay out, so we stub scrollHeight/clientHeight and the scroll
 * methods to assert which scroller SectionNav drives.
 */
describe('SectionNav scrollToSection', () => {
  let scrollToSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    scrollToSpy = vi.fn();
    (window as any).scrollTo = scrollToSpy;
  });

  afterEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  const sizeOf = (el: HTMLElement, scrollH: number, clientH: number) => {
    Object.defineProperty(el, 'scrollHeight', { value: scrollH, configurable: true });
    Object.defineProperty(el, 'clientHeight', { value: clientH, configurable: true });
  };

  it('scrolls the window when the only overflow ancestor is a non-scrollable body', () => {
    // Section sits directly under body; body is not actually scrollable.
    const section = document.createElement('div');
    section.id = 'sec-a';
    document.body.appendChild(section);
    sizeOf(document.body, 1000, 1000); // overflow auto in jsdom default? force not-scrollable

    const { getByRole } = render(<SectionNav items={[{ id: 'sec-a', label: 'A' }]} />);
    fireEvent.click(getByRole('button', { name: 'A' }));

    expect(scrollToSpy).toHaveBeenCalledTimes(1);
  });

  it('scrolls an inner pane when an ancestor is actually scrollable', () => {
    const pane = document.createElement('div');
    pane.style.overflowY = 'auto';
    sizeOf(pane, 2000, 500); // scrollHeight > clientHeight ⇒ a real scroller
    const scrollBySpy = vi.fn();
    (pane as any).scrollBy = scrollBySpy;
    pane.getBoundingClientRect = () => ({ top: 0 }) as DOMRect;

    const section = document.createElement('div');
    section.id = 'sec-b';
    section.getBoundingClientRect = () => ({ top: 300 }) as DOMRect;
    pane.appendChild(section);
    document.body.appendChild(pane);

    const { getByRole } = render(<SectionNav items={[{ id: 'sec-b', label: 'B' }]} />);
    fireEvent.click(getByRole('button', { name: 'B' }));

    expect(scrollBySpy).toHaveBeenCalledTimes(1);
    expect(scrollToSpy).not.toHaveBeenCalled();
  });

  const paneWithSection = (id: string) => {
    const pane = document.createElement('div');
    pane.style.overflowY = 'auto';
    sizeOf(pane, 2000, 500);
    const scrollBySpy = vi.fn();
    Object.assign(pane, { scrollBy: scrollBySpy });
    pane.getBoundingClientRect = () => ({ top: 0 }) as DOMRect;
    const section = document.createElement('div');
    section.id = id;
    section.getBoundingClientRect = () => ({ top: 400 }) as DOMRect;
    pane.appendChild(section);
    document.body.appendChild(pane);
    return scrollBySpy;
  };

  it('clears a tall chip row above the content by its real height', () => {
    const scrollBySpy = paneWithSection('sec-row');
    const { getByRole, container } = render(<SectionNav items={[{ id: 'sec-row', label: 'Row' }]} />);
    const nav = container.querySelector('nav') as HTMLElement;
    nav.getBoundingClientRect = () => ({ height: 200, top: 0 }) as DOMRect;
    fireEvent.click(getByRole('button', { name: 'Row' }));
    // 400 - (200 + 16 clearance)
    expect(scrollBySpy).toHaveBeenCalledWith({ top: 184, behavior: 'smooth' });
  });

  it('does not count the landscape rail height: it sits beside the content (#4173 L25)', () => {
    const scrollBySpy = paneWithSection('sec-rail');
    const { getByRole, container } = render(<SectionNav items={[{ id: 'sec-rail', label: 'Rail' }]} />);
    const nav = container.querySelector('nav') as HTMLElement;
    nav.style.flexDirection = 'column';
    nav.getBoundingClientRect = () => ({ height: 300, top: 0 }) as DOMRect;
    fireEvent.click(getByRole('button', { name: 'Rail' }));
    // Floor of 50 px, not 300 + 16: the section lands near the top, not off-screen.
    expect(scrollBySpy).toHaveBeenCalledWith({ top: 350, behavior: 'smooth' });
  });

  it('does nothing when the target section id is absent', () => {
    const { getByRole } = render(<SectionNav items={[{ id: 'missing', label: 'X' }]} />);
    fireEvent.click(getByRole('button', { name: 'X' }));
    expect(scrollToSpy).not.toHaveBeenCalled();
  });
});

/**
 * Selected-category state (#5069). The picker had none, which is survivable
 * only while every button is on screen at once. Once it has to scroll — the
 * landscape rail, the portrait chip row — the user cannot otherwise tell which
 * category they are in.
 */
describe('SectionNav selected state', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  const mountSections = (ids: string[]) => {
    for (const id of ids) {
      const section = document.createElement('div');
      section.id = id;
      // jsdom lays nothing out, so every rect is at 0 — i.e. above the reading
      // line. Left alone, the scrollspy would call the LAST section current.
      section.getBoundingClientRect = () => ({ top: 5000 }) as DOMRect;
      document.body.appendChild(section);
    }
  };

  it('marks the clicked category as current', () => {
    (window as any).scrollTo = vi.fn();
    mountSections(['sec-a', 'sec-b']);
    const { getByRole } = render(
      <SectionNav
        items={[
          { id: 'sec-a', label: 'A' },
          { id: 'sec-b', label: 'B' },
        ]}
      />
    );

    fireEvent.click(getByRole('button', { name: 'B' }));
    expect(getByRole('button', { name: 'B' })).toHaveAttribute('aria-current', 'true');
    expect(getByRole('button', { name: 'A' })).not.toHaveAttribute('aria-current');
  });

  it('falls back to the first category when nothing has scrolled past the line', () => {
    mountSections(['sec-a', 'sec-b']);
    const { getByRole } = render(
      <SectionNav
        items={[
          { id: 'sec-a', label: 'A' },
          { id: 'sec-b', label: 'B' },
        ]}
      />
    );
    expect(getByRole('button', { name: 'A' })).toHaveAttribute('aria-current', 'true');
  });

  it('picks the section nearest the line, not the last one in list order (two-column page)', () => {
    // Settings renders two columns: a right-column section listed late sits
    // near the top of the page. At scroll 0 the first left-column section,
    // level with it, is the one in view.
    const tops: Record<string, number> = { 'sec-a': 100, 'sec-b': 600, 'sec-c': 100 };
    for (const [id, top] of Object.entries(tops)) {
      const section = document.createElement('div');
      section.id = id;
      section.getBoundingClientRect = () => ({ top }) as DOMRect;
      document.body.appendChild(section);
    }
    const { getByRole } = render(
      <SectionNav
        items={[
          { id: 'sec-a', label: 'A' },
          { id: 'sec-b', label: 'B' },
          { id: 'sec-c', label: 'C' },
        ]}
      />
    );
    expect(getByRole('button', { name: 'A' })).toHaveAttribute('aria-current', 'true');
  });

  it('passes an extra class through to the nav so callers can re-shape it', () => {
    const { container } = render(<SectionNav items={[]} className="rail" />);
    const nav = container.querySelector('nav');
    expect(nav?.className).toContain('section-nav');
    expect(nav?.className).toContain('rail');
  });
});

describe('SectionNav groups', () => {
  it('renders items in the order given, with a heading wherever the group changes', () => {
    const { container, getByPlaceholderText } = render(
      <SectionNav
        searchable
        searchPlaceholder="filter"
        items={[
          { id: 'pinned', label: 'Pinned' },
          { id: 'a1', label: 'A1', group: 'Alpha' },
          { id: 'a2', label: 'A2', group: 'Alpha' },
          { id: 'b1', label: 'B1', group: 'Beta' },
        ]}
      />,
    );
    const sequence = () =>
      Array.from(container.querySelector('nav')!.children)
        .filter((el) => el.tagName === 'BUTTON' || el.tagName === 'DIV' && el.textContent)
        .map((el) => el.textContent);
    expect(sequence()).toEqual(['Pinned', 'Alpha', 'A1', 'A2', 'Beta', 'B1']);
    // Filtering keeps the given order; it never regroups or reorders.
    fireEvent.change(getByPlaceholderText('filter'), { target: { value: 'b1' } });
    expect(sequence()).toEqual(['Beta', 'B1']);
  });
});

describe('SectionNav hash jump', () => {
  afterEach(() => {
    window.history.replaceState(null, '', window.location.pathname);
  });

  // `#%E0` is not valid percent-encoding; decodeURIComponent throws URIError.
  it('ignores a malformed hash on mount instead of throwing', () => {
    window.history.replaceState(null, '', `${window.location.pathname}#%E0`);
    expect(() => render(<SectionNav items={[{ id: 'sec-a', label: 'A' }]} />)).not.toThrow();
  });

  it('ignores a malformed hash on hashchange instead of throwing', () => {
    render(<SectionNav items={[{ id: 'sec-a', label: 'A' }]} />);
    window.history.replaceState(null, '', `${window.location.pathname}#%E0`);
    const errors: unknown[] = [];
    const onError = (e: ErrorEvent) => { errors.push(e.error); e.preventDefault(); };
    window.addEventListener('error', onError);
    try {
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    } finally {
      window.removeEventListener('error', onError);
    }
    expect(errors).toEqual([]);
  });
});
