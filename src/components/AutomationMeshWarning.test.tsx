/**
 * @vitest-environment jsdom
 *
 * Mesh-etiquette warning on the source Automation pages.
 */
import React from 'react';
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { AutomationMeshWarning } from './AutomationMeshWarning';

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
});
