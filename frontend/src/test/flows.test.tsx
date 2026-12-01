import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import App from '../App';
import { createMockSightline } from '../dev/mockVault';

type Mock = ReturnType<typeof createMockSightline>;

async function mount(seed: boolean): Promise<Mock> {
  const mock = createMockSightline({ seed });
  await mock.ready;
  window.sightline = mock;
  render(<App />);
  return mock;
}

async function expectNoAxeViolations() {
  const res = await axe.run(document.body, { rules: { 'color-contrast': { enabled: false } } }); // jsdom has no layout
  const summary = res.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
  expect(summary).toEqual([]);
}

beforeEach(() => {
  window.localStorage.clear();
});

test('first run: setup shows the recovery code once, then guided details', async () => {
  const user = userEvent.setup();
  await mount(false);
  expect(await screen.findByRole('heading', { level: 1, name: /welcome to sightline/i })).toHaveFocus();
  await expectNoAxeViolations();

  await user.type(screen.getByLabelText(/your name for this profile/i), 'Priya');
  await user.type(screen.getByLabelText(/choose a pin/i), '482913');
  await user.type(screen.getByLabelText(/type the pin again/i), '482913');
  await user.click(screen.getByRole('button', { name: /create my profile/i }));

  expect(await screen.findByRole('heading', { name: /save your recovery code/i })).toBeInTheDocument();
  // Screen-reader text spells the code group by group.
  expect(screen.getByText(/recovery code, group by group: group 1:/i)).toBeInTheDocument();
  const cont = screen.getByRole('button', { name: /continue/i });
  expect(cont).toBeDisabled();
  await user.click(screen.getByLabelText(/i have written down/i));
  await user.click(cont);

  expect(await screen.findByRole('heading', { level: 1, name: /question 1 of/i })).toBeInTheDocument();
  expect(screen.queryByText(/group 1:/i)).not.toBeInTheDocument(); // never shown again
  await user.type(screen.getByLabelText(/^title/i), 'Ms');
  await user.click(screen.getByRole('button', { name: /save and next/i }));
  expect(await screen.findByRole('heading', { level: 1, name: /question 2 of/i })).toBeInTheDocument();
});

test('unlock: wrong PIN error is shown; onLocked returns to unlock', async () => {
  const user = userEvent.setup();
  const mock = await mount(true);
  await screen.findByRole('heading', { name: /unlock sightline/i });
  await expectNoAxeViolations();

  await user.type(screen.getByLabelText(/your pin/i), 'wrong-pin');
  await user.click(screen.getByRole('button', { name: /^unlock$/i }));
  expect(await screen.findByRole('alert')).toHaveTextContent(/that pin didn't work/i);

  await user.type(screen.getByLabelText(/your pin/i), '246810');
  await user.click(screen.getByRole('button', { name: /^unlock$/i }));
  await screen.findByRole('heading', { name: /fill this page/i });

  await act(async () => {
    await mock.vault.lock();
  });
  expect(await screen.findByRole('heading', { name: /unlock sightline/i })).toBeInTheDocument();
});

test('fill: one fill_batch for standard fields, a separate sensitive_field approval for the passport', async () => {
  const user = userEvent.setup();
  const mock = await mount(true);
  const approvals: unknown[] = [];
  const orig = mock.vault.recordApproval;
  mock.vault.recordApproval = async (input) => {
    approvals.push(input);
    return orig(input);
  };

  await user.type(await screen.findByLabelText(/your pin/i), '246810');
  await user.click(screen.getByRole('button', { name: /^unlock$/i }));
  await screen.findByRole('heading', { name: /fill this page/i });

  act(() => mock.__emitForm());
  await screen.findByRole('heading', { name: /ready to fill/i });
  await expectNoAxeViolations();

  // Passport is masked and not part of the batch list.
  const sens = screen.getByRole('region', { name: /sensitive details/i });
  expect(within(sens).getByText(/ending in 7 3/i)).toBeInTheDocument();
  expect(screen.getByRole('region', { name: /not in your profile/i })).toHaveTextContent(/meal/i);
  expect(screen.getByRole('region', { name: /enter these yourself/i })).toHaveTextContent(/card number/i);

  await user.click(screen.getByRole('button', { name: /fill 6 details/i }));
  expect((await screen.findAllByText(/filled and confirmed 6 fields/i)).length).toBeGreaterThan(0);
  expect(approvals[0]).toMatchObject({ kind: 'fill_batch', method: 'tap' });
  expect((approvals[0] as { fieldKeys: string[] }).fieldKeys).not.toContain('documents.passport_number');

  await user.click(within(sens).getByRole('button', { name: /enter my passport number/i }));
  await waitFor(() => expect(approvals[1]).toMatchObject({ kind: 'sensitive_field', fieldKeys: ['documents.passport_number'], decision: 'approved' }));

  // Summary + final action approval (Sightline never submits).
  await user.click(screen.getByRole('button', { name: /review what was filled/i }));
  await screen.findByRole('heading', { name: /what sightline entered/i });
  await user.click(screen.getByRole('button', { name: /i'll press submit myself/i }));
  await waitFor(() => expect(approvals[2]).toMatchObject({ kind: 'final_action' }));
  await expectNoAxeViolations();
});

test('keyboard: Alt+2 opens My details; sensitive values stay masked', async () => {
  const user = userEvent.setup();
  await mount(true);
  await user.type(await screen.findByLabelText(/your pin/i), '246810{Enter}');
  await screen.findByRole('heading', { name: /fill this page/i });
  await user.keyboard('{Alt>}2{/Alt}');
  expect(await screen.findByRole('heading', { level: 1, name: /my details/i })).toHaveFocus();
  expect(await screen.findByText(/hidden, ending in 7 3/i)).toBeInTheDocument();
  expect(screen.queryByText('Z1234573')).not.toBeInTheDocument();
  await expectNoAxeViolations();
});
