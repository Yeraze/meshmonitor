/** @vitest-environment jsdom */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { MeshCoreCoreScopeSection } from './MeshCoreCoreScopeSection';

const { api, perms, toast } = vi.hoisted(() => ({
  api: { get: vi.fn(), put: vi.fn() },
  perms: { admin: true },
  toast: vi.fn(),
}));
vi.mock('../../services/api', () => ({ default: api }));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ authStatus: { user: { isAdmin: perms.admin } }, hasPermission: () => true }) }));
vi.mock('../ToastContainer', () => ({ useToast: () => ({ showToast: toast }) }));
vi.mock('react-i18next', () => {
  const t = (k: string, d?: string) => d ?? k;
  return { useTranslation: () => ({ t }) };
});

const field = () => screen.getByLabelText('CoreScope URL') as HTMLInputElement;

describe('MeshCoreCoreScopeSection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    perms.admin = true;
    api.get.mockResolvedValue({ success: true, data: { url: 'https://old.example.com' } });
  });

  it('asks for nothing and draws nothing for a non-admin, whatever they are granted', () => {
    perms.admin = false;
    const { container } = render(<MeshCoreCoreScopeSection sourceId="s 1" />);
    expect(container).toBeEmptyDOMElement();
    expect(api.get).not.toHaveBeenCalled();
  });

  it('loads and saves the URL of this source', async () => {
    api.put.mockResolvedValue({ success: true, data: { url: 'https://new.example.com' } });
    render(<MeshCoreCoreScopeSection sourceId="s 1" />);
    await waitFor(() => expect(field().value).toBe('https://old.example.com'));
    fireEvent.change(field(), { target: { value: 'https://new.example.com/' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(field().value).toBe('https://new.example.com'));
    expect(api.put).toHaveBeenCalledWith('/api/sources/s%201/meshcore/corescope', { url: 'https://new.example.com/' });
    expect(toast).toHaveBeenCalledWith('CoreScope URL saved', 'success');
  });

  it('shows the reason when a save is refused, and keeps the text', async () => {
    api.put.mockRejectedValue(new Error('not allowed'));
    render(<MeshCoreCoreScopeSection sourceId="s1" />);
    await waitFor(() => expect(field()).toBeEnabled());
    fireEvent.change(field(), { target: { value: 'http://169.254.169.254' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('not allowed', 'error'));
    expect(field().value).toBe('http://169.254.169.254');
  });

  it('a failed load leaves the field off', async () => {
    api.get.mockRejectedValue(new Error('x'));
    render(<MeshCoreCoreScopeSection sourceId="s1" />);
    await waitFor(() => expect(api.get).toHaveBeenCalled());
    expect(field()).toBeDisabled();
  });
});
