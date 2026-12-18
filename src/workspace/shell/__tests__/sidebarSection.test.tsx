/**
 * @vitest-environment jsdom
 *
 * A collapsible sidebar group points its header at the region it controls
 * only while that region exists: collapsed, the region is unmounted, so an
 * aria-controls id would name nothing.
 */
import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import SidebarSection from '../SidebarSection';

describe('SidebarSection', () => {
  it('aria-controls names the mounted region, and is dropped while collapsed', () => {
    render(<SidebarSection title="Channels"><p>LongFast</p></SidebarSection>);
    const header = screen.getByRole('button', { name: 'Channels' });
    const id = header.getAttribute('aria-controls');
    expect(id).toBeTruthy();
    expect(document.getElementById(id!)).toContainElement(screen.getByText('LongFast'));

    fireEvent.click(header);
    expect(header).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('LongFast')).toBeNull();
    expect(header).not.toHaveAttribute('aria-controls');

    fireEvent.click(header);
    expect(header.getAttribute('aria-controls')).toBe(id);
    expect(document.getElementById(id!)).not.toBeNull();
  });
});
