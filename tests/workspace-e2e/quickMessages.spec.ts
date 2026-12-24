/**
 * Quick message chips (#6930) sit in composers whose rows are styled in
 * different places. In each: the chips take a full-width line above the text
 * box, the box and Send still share one line, nothing scrolls sideways, chips
 * are phone targets, and a tap fills the box without sending.
 */
import { expect, test, type Page } from '@playwright/test';
import { routeFixtures } from './fixtureRoutes';
import { meshcoreFixtures } from '../../src/workspace/__fixtures__/meshcore';

const saved = ['OK', 'On my way', 'Need a pickup at the north trailhead', 'Radio check', 'QTH']
  .map((label) => ({ label, text: `${label}!` }));
const pickPhoneOption = (page: Page, value: string) =>
  page.locator(`select:has(option[value="${value}"])`).first().selectOption(value);

const CASES: Array<{ name: string; layout: string; path: string; mc?: boolean; open?: (page: Page, phone: boolean) => Promise<void> }> = [
  { name: 'Classic channel', layout: 'classic', path: '/source/src-g2/channels', open: (page) => pickPhoneOption(page, '1') },
  {
    name: 'Classic DM', layout: 'classic', path: '/source/src-g2/messages',
    open: async (page, phone) => {
      if (phone) await pickPhoneOption(page, '!a1b2c302');
      else await page.getByText('Athens Rover').first().click();
    },
  },
  { name: 'Classic Unified Messages', layout: 'classic', path: '/unified/messages' },
  {
    name: 'Classic MeshCore channel', layout: 'classic', path: '/source/src-heltec', mc: true,
    open: async (page) => {
      await page.getByRole('button', { name: 'Channels', exact: true }).first().click();
      await page.getByText('Public').first().click();
    },
  },
  { name: 'Workspace channel', layout: 'workspace', path: '/source/src-g2/channel/0' },
  { name: 'Workspace DM', layout: 'workspace', path: '/source/src-g2/dm/!a1b2c302' },
  { name: 'Workspace MeshCore channel', layout: 'workspace', path: '/source/src-heltec/channel/1', mc: true },
  { name: 'Workspace Overview messages', layout: 'workspace', path: '/overview/messages' },
];

for (const width of [1280, 390]) {
  for (const c of CASES) {
    test(`${c.name} at ${width} px: chips sit above the box and fill it`, async ({ page }) => {
      const phone = width < 768;
      await page.setViewportSize({ width, height: 844 });
      await routeFixtures(page, {
        ...(c.mc ? meshcoreFixtures() : {}),
        'GET /api/user/preferences': () => ({
          success: true, data: { preferences: { layout: c.layout, 'workspace.bannerDismissed': true, 'chat.quickMessages': saved } },
        }),
      });
      await page.goto(c.path);
      await c.open?.(page, phone);
      const chips = page.getByRole('group', { name: 'Quick messages' });
      const box = page.locator('textarea.message-input');
      await chips.scrollIntoViewIfNeeded();
      await expect(chips.getByRole('button')).toHaveText(saved.slice(0, 4).map((m) => m.label));

      // One evaluate, so late content above cannot move the page between measurements.
      const [chipsRect, boxRect, sendRect, chipRect] = await chips.evaluate((el) => {
        const row = el.parentElement!;
        // Classic's bell and position buttons share the send-btn class; Send comes last.
        const send = [...row.querySelectorAll('.send-btn')].at(-1)!;
        return [el, row.querySelector('textarea.message-input')!, send, el.querySelector('button')!].map((e) => {
          const { x, y, width: w, height } = e.getBoundingClientRect();
          return { x, y, width: w, height };
        });
      });
      expect(boxRect.y).toBeGreaterThanOrEqual(chipsRect.y + chipsRect.height);
      expect(sendRect.y).toBeLessThan(boxRect.y + boxRect.height);
      expect(sendRect.y + sendRect.height).toBeGreaterThan(boxRect.y);
      expect(sendRect.x).toBeGreaterThanOrEqual(boxRect.x + boxRect.width);
      expect(chipsRect.x + chipsRect.width).toBeGreaterThanOrEqual(sendRect.x + sendRect.width - 1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      if (phone) expect(chipRect.height).toBeGreaterThanOrEqual(44);

      if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/${c.name.replace(/ /g, '-')}-${width}.png` });
      await chips.getByRole('button', { name: 'On my way' }).click();
      await expect(box).toHaveValue('On my way!');
      await expect(box).toBeFocused();
    });
  }
}
