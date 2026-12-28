import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clearScopedSession, connectStorybook, getScopedToken, signOutStorybook } from '../src/auth';
import { Panel } from '../src/components/Panel';
import { DEFAULT_API_BASE } from '../src/constants';

const scope = {
  connectionId: '11111111-1111-4111-8111-111111111111',
  projectId: 'project',
  apiBase: 'https://crrt.test/api/',
  dashboardUrl: 'https://crrt.test',
};
const other = { ...scope, connectionId: '22222222-2222-4222-8222-222222222222' };
const token = `crrt_widget_${'t'.repeat(43)}`;
let parameters: Partial<typeof scope>;
const request = vi.fn<typeof fetch>();

vi.mock('storybook/manager-api', () => ({
  useParameter: () => parameters,
  useStorybookApi: () => ({ getCurrentStoryData: () => ({ title: 'Button', name: 'Primary' }) }),
  useStorybookState: () => ({ storyId: 'button--primary' }),
}));
vi.mock('../src/runtime-config', () => ({ getInjectedCrrtParameters: () => ({}) }));
vi.mock('../src/components/ComplianceSection', () => ({ ComplianceSection: () => null }));
vi.mock('../src/components/FeedbackSection', () => ({ FeedbackSection: () => null }));

function stubSignIn(accessToken = token) {
  const popup = {
    close: vi.fn(),
    location: { replace: (href: string) => {
      const url = new URL(href);
      const event = new Event('message');
      Object.assign(event, {
        origin: url.origin,
        source: popup,
        data: { type: 'crrt:storybook-auth', state: url.searchParams.get('state'), code: 'c'.repeat(43) },
      });
      window.dispatchEvent(event);
    } },
  };
  vi.spyOn(window, 'open').mockReturnValue(popup as unknown as Window);
  request.mockResolvedValueOnce(Response.json({
    accessToken, displayName: 'Ada', expiresAt: new Date(Date.now() + 60_000).toISOString(),
  }));
}

function eligibility() {
  return request.mockImplementation(async (_url, options) => {
    const headers = new Headers(options?.headers);
    return headers.has('Authorization')
      ? Response.json({ state: 'ready' })
      : Response.json({ code: 'authentication_required' }, { status: 401 });
  });
}

beforeEach(() => {
  parameters = scope;
  request.mockReset();
  vi.stubGlobal('fetch', request);
});

afterEach(() => {
  cleanup();
  clearScopedSession(scope);
  clearScopedSession(other);
  clearScopedSession({ ...scope, apiBase: undefined });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('waits for server revocation before signing out and refreshes eligibility without the token', async () => {
  stubSignIn();
  await connectStorybook(scope);
  eligibility();
  render(<Panel />);
  await screen.findByText('Connected to CRRT');
  let complete!: (response: Response) => void;
  request.mockImplementationOnce(() => new Promise(resolve => { complete = resolve; }));

  fireEvent.click(screen.getByRole('button', { name: 'Sign out of this Storybook' }));
  expect((screen.getByRole('button', { name: 'Signing out…' }) as HTMLButtonElement).disabled).toBe(true);
  expect(getScopedToken(scope)).toBe(token);
  expect(request).toHaveBeenLastCalledWith(
    `https://crrt.test/api/v1/storybook/auth/exchange?connectionId=${scope.connectionId}`,
    { method: 'DELETE', credentials: 'omit', redirect: 'error', signal: expect.any(AbortSignal), headers: { Authorization: `Bearer ${token}` } },
  );

  await act(async () => { complete(new Response(null, { status: 204 })); });
  await screen.findByRole('button', { name: 'Sign in to CRRT' });
  expect(getScopedToken(scope)).toBeUndefined();
  expect(screen.queryByRole('button', { name: /Sign out of this Storybook/ })).toBeNull();
  expect(request).toHaveBeenLastCalledWith(expect.stringMatching(/\/eligibility$/), { cache: 'no-store', credentials: 'omit', headers: {} });
});

it.each(['network', 500, 405, 200])('offers a retry after %s even without eligible feedback', async (failure) => {
  stubSignIn();
  await connectStorybook(scope);
  eligibility();
  request.mockResolvedValueOnce(Response.json({ code: 'access_denied' }, { status: 403 }));
  render(<Panel />);
  await screen.findByText("This CRRT project isn't available to your account.");
  if (failure === 'network') request.mockRejectedValueOnce(new TypeError('Network error'));
  else request.mockResolvedValueOnce(new Response(null, { status: Number(failure) }));

  fireEvent.click(screen.getByRole('button', { name: 'Sign out of this Storybook' }));
  await screen.findByText('Could not sign out of CRRT. Try again.');
  expect(getScopedToken(scope)).toBe(token);

  request.mockResolvedValueOnce(new Response(null, { status: 401 }));
  fireEvent.click(screen.getByRole('button', { name: 'Sign out of this Storybook' }));
  await waitFor(() => expect(getScopedToken(scope)).toBeUndefined());
  expect(screen.queryByText('Could not sign out of CRRT. Try again.')).toBeNull();
});

it('does not discard a newer token or another connection when a delayed sign-out completes', async () => {
  stubSignIn();
  await connectStorybook(scope);
  stubSignIn();
  await connectStorybook(other);
  let complete!: (response: Response) => void;
  request.mockImplementationOnce(() => new Promise(resolve => { complete = resolve; }));
  const signingOut = signOutStorybook(scope);
  const replacement = `crrt_widget_${'r'.repeat(43)}`;
  stubSignIn(replacement);
  await connectStorybook(scope);
  complete(new Response(null, { status: 204 }));
  await signingOut;
  expect(getScopedToken(scope)).toBe(replacement);
  expect(getScopedToken(other)).toBe(token);
});

it('uses the default API base and skips the request without a session', async () => {
  const defaults = { ...scope, apiBase: undefined };
  await signOutStorybook(defaults);
  expect(request).not.toHaveBeenCalled();
  stubSignIn();
  await connectStorybook(defaults);
  request.mockResolvedValueOnce(new Response(null, { status: 204 }));
  await signOutStorybook(defaults);
  expect(request).toHaveBeenLastCalledWith(`${DEFAULT_API_BASE}/v1/storybook/auth/exchange?connectionId=${scope.connectionId}`, expect.anything());
  expect(getScopedToken(defaults)).toBeUndefined();
});

it('keeps sign-in and sign-out from overlapping in the panel', async () => {
  stubSignIn();
  await connectStorybook(scope);
  eligibility();
  request.mockResolvedValueOnce(Response.json({ code: 'access_denied' }, { status: 403 }));
  render(<Panel />);
  await screen.findByText("This CRRT project isn't available to your account.");
  let completeSignOut!: (response: Response) => void;
  request.mockImplementationOnce(() => new Promise(resolve => { completeSignOut = resolve; }));
  fireEvent.click(screen.getByRole('button', { name: 'Sign out of this Storybook' }));
  const open = vi.mocked(window.open);
  open.mockClear();
  fireEvent.click(screen.getByRole('button', { name: 'Sign in to CRRT' }));
  expect(open).not.toHaveBeenCalled();
  await act(async () => { completeSignOut(new Response(null, { status: 500 })); });

  let completeSignIn!: (response: Response) => void;
  stubSignIn();
  request.mockReset();
  request.mockImplementationOnce(() => new Promise(resolve => { completeSignIn = resolve; }));
  fireEvent.click(screen.getByRole('button', { name: 'Sign in to CRRT' }));
  await waitFor(() => expect(request).toHaveBeenCalledOnce());
  fireEvent.click(screen.getByRole('button', { name: 'Sign out of this Storybook' }));
  expect(request).toHaveBeenCalledOnce();
  eligibility();
  const replacement = `crrt_widget_${'s'.repeat(43)}`;
  await act(async () => {
    completeSignIn(Response.json({ accessToken: replacement, displayName: 'Ada', expiresAt: new Date(Date.now() + 60_000).toISOString() }));
  });
  expect(getScopedToken(scope)).toBe(replacement);
  expect(screen.queryByText('Could not sign out of CRRT. Try again.')).toBeNull();
});

it('keeps a revocation error on its original connection and deployment', async () => {
  const deployment = { ...scope, apiBase: 'https://preview.crrt.test/api' };
  for (const input of [scope, other, deployment]) {
    stubSignIn();
    await connectStorybook(input);
  }
  eligibility();
  const { rerender } = render(<Panel />);
  await screen.findByText('Connected to CRRT');
  request.mockResolvedValueOnce(new Response(null, { status: 500 }));
  fireEvent.click(screen.getByRole('button', { name: 'Sign out of this Storybook' }));
  await screen.findByText('Could not sign out of CRRT. Try again.');

  for (const input of [other, deployment, {}]) {
    parameters = input;
    rerender(<Panel />);
    expect(screen.queryByText('Could not sign out of CRRT. Try again.')).toBeNull();
  }
  expect(screen.queryByRole('button', { name: 'Sign out of this Storybook' })).toBeNull();
  clearScopedSession(deployment);
});
