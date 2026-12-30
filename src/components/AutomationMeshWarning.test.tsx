/**
 * @vitest-environment jsdom
 *
 * Mesh-etiquette warning on the source Automation pages.
 */
import React from 'react';
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { AutomationMeshWarning } from './AutomationMeshWarning';
import { BOT_ETIQUETTE_URL } from '../constants/docsLinks';

describe('AutomationMeshWarning', () => {
  it('renders a warning note', () => {
    render(<AutomationMeshWarning />);
    const note = screen.getByTestId('automation-mesh-warning');
    expect(note).toHaveAttribute('role', 'note');
    expect(note.textContent).toMatch(/mesh_warning\.title|Warning/);
    expect(note.textContent).toMatch(/mesh_warning\.body|spam/);
    expect(screen.getByRole('heading', { level: 2 }).textContent).toMatch(/mesh_warning\.title|Warning/);
    expect(note.querySelector('strong')?.textContent).toMatch(/mesh_warning\.responsibly|responsibly/);
  });

  it('links to the bot, script and add-on etiquette guide in a new tab', () => {
    render(<AutomationMeshWarning />);
    const link = screen.getByRole('link', { name: /mesh_warning\.etiquette_link|etiquette/ });
    expect(link).toHaveAttribute('href', BOT_ETIQUETTE_URL);
    expect(BOT_ETIQUETTE_URL).toBe('https://meshmonitor.org/features/bot-etiquette.html');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(screen.getByTestId('automation-mesh-warning').textContent).toMatch(/mesh_warning\.local_group|local mesh group/);
  });
});
