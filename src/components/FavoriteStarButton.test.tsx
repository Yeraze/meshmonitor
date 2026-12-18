/**
 * @vitest-environment jsdom
 *
 * Each telemetry graph's favourite star is a toggle named for its graph
 * (#6365): a screen reader tells "Favorite Battery Level" from "Favorite
 * Voltage" and hears whether each is on.
 */
import { describe, it, expect, vi } from 'vitest';
import { render as rtlRender, screen, fireEvent } from '@testing-library/react';
import { createInstance } from 'i18next';
import { I18nextProvider } from 'react-i18next';
import en from '../../public/locales/en.json';
import FavoriteStarButton from './FavoriteStarButton';

const i18n = createInstance();
void i18n.init({
  lng: 'en',
  resources: { en: { translation: en } },
  initAsync: false,
  interpolation: { escapeValue: false },
  react: { useSuspense: false },
});
const render = (ui: React.ReactElement) => rtlRender(<I18nextProvider i18n={i18n}>{ui}</I18nextProvider>);

describe('FavoriteStarButton', () => {
  it('is named for its graph and says whether it is on', () => {
    render(
      <>
        <FavoriteStarButton graphName="Battery Level" favorited onClick={() => {}} />
        <FavoriteStarButton graphName="Voltage" favorited={false} onClick={() => {}} />
      </>,
    );
    expect(screen.getByRole('button', { name: 'Favorite Battery Level' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Favorite Voltage' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('button', { name: 'Favorite Voltage' })).toHaveAttribute('title', 'Add to favorites');
    expect(screen.getByRole('button', { name: 'Favorite Battery Level' })).toHaveAttribute('title', 'Remove from favorites');
  });

  it('keeps the shared star classes, or takes the caller\'s, and toggles on click', () => {
    const onClick = vi.fn();
    const { container } = render(<FavoriteStarButton graphName="Voltage" favorited onClick={onClick} />);
    expect(container.querySelector('button')).toHaveClass('favorite-btn', 'favorited');
    fireEvent.click(screen.getByRole('button'));
    expect(onClick).toHaveBeenCalledTimes(1);
    render(<FavoriteStarButton graphName="Rate" favorited={false} onClick={onClick} className="own" />);
    expect(screen.getByRole('button', { name: 'Favorite Rate' })).toHaveClass('own');
  });
});
