/**
 * @vitest-environment jsdom
 */
import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { FloodFeatureConfirmDialog } from './FloodFeatureConfirmDialog';

vi.mock('react-i18next', async () => {
  const { createReactI18nextMock } = await import('../test/mockI18n');
  return createReactI18nextMock();
});

describe('FloodFeatureConfirmDialog', () => {
  it('names the feature and its impact, and reports the answer', () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    render(<FloodFeatureConfirmDialog isOpen featureName="Auto Traceroute" onConfirm={onConfirm} onCancel={onCancel} />);
    expect(screen.getByText('Enable Auto Traceroute?')).toBeInTheDocument();
    expect(screen.getByText(/Auto Traceroute causes a significant amount of flood traffic/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Enable anyway' }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: /cancel/i }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('renders nothing when closed', () => {
    render(<FloodFeatureConfirmDialog isOpen={false} featureName="X" onConfirm={vi.fn()} onCancel={vi.fn()} />);
    expect(screen.queryByText(/flood traffic/)).toBeNull();
  });
});
