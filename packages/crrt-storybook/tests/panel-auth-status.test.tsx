import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearScopedSession, getScopedToken } from '../src/auth';
import { Panel } from '../src/components/Panel';

const a = {
  connectionId: '11111111-1111-4111-8111-111111111111',
  projectId: 'project',
  apiBase: 'https://crrt.test/api',
  dashboardUrl: 'https://crrt.test',
};
const b = { ...a, connectionId: '22222222-2222-4222-8222-222222222222' };
const preview = { ...a, apiBase: 'https://preview.crrt.test/api' };
type Scope = typeof a;
let parameters: Scope;
type Reply = () => Response | Promise<Response>;
let onCheck: ((scope: string) => Response | Promise<Response> | undefined) | undefined;
let onDelete: Reply;
const deletes: string[] = [];
const checks: string[] = [];
let showFeedback: boolean;

vi.mock('storybook/manager-api', () => ({
  useParameter: () => parameters,
  useStorybookApi: () => ({ getCurrentStoryData: () => ({ title: 'Button', name: 'Primary' }) }),
  useStorybookState: () => ({ storyId: 'button--primary' }),
}));
vi.mock('../src/runtime-config', () => ({ getInjectedCrrtParameters: () => ({}) }));
vi.mock('../src/components/ComplianceSection', () => ({ ComplianceSection: () => null }));
vi.mock('../src/components/FeedbackSection', async (original) => {
  const { FeedbackSection } = await original<typeof import('../src/components/FeedbackSection')>();
  return { FeedbackSection: (props: React.ComponentProps<typeof FeedbackSection>) => showFeedback ? <FeedbackSection {...props} /> : null };
});

function deferred() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>(done => { resolve = done; });
  return { promise, resolve };
}
const never = () => new Promise<Response>(() => {});
const ready = () => Response.json({ state: 'ready' });
const denied = () => Response.json({ code: 'access_denied' }, { status: 403 });
const ended = () => new Response(null, { status: 204 });

/** Open sign-in windows, finished or closed by each test. */
const windows: Array<{ closed: boolean; close: () => void; finish: () => void }> = [];
function openWindow() {
  let url: URL;
  const popup = {
    closed: false,
    close: () => { popup.closed = true; },
    location: { replace: (href: string) => { url = new URL(href); } },
    finish: () => {
      const event = new Event('message');
      Object.assign(event, {
        origin: url.origin, source: popup,
        data: { type: 'crrt:storybook-auth', state: url.searchParams.get('state'), code: 'c'.repeat(43) },
      });
      window.dispatchEvent(event);
    },
  };
  windows.push(popup);
  return popup as unknown as Window;
}

beforeEach(() => {
  parameters = a;
  onCheck = undefined;
  onDelete = ended;
  showFeedback = false;
  deletes.length = checks.length = windows.length = 0;
  vi.spyOn(window, 'open').mockImplementation(openWindow);
  vi.stubGlobal('fetch', vi.fn(async (url: string, options: RequestInit = {}) => {
    if (options.method === 'DELETE') { deletes.push(url); return onDelete(); }
    if (options.method === 'POST') {
      return Response.json({
        accessToken: `crrt_widget_${'t'.repeat(43)}`, displayName: 'Ada', expiresAt: new Date(Date.now() + 60_000).toISOString(),
      });
    }
    checks.push(url);
    if (!new Headers(options.headers).has('Authorization')) return Response.json({ code: 'authentication_required' }, { status: 401 });
    return onCheck?.(url) ?? ready();
  }));
});
afterEach(() => {
  cleanup();
  for (const scope of [a, b, preview]) clearScopedSession(scope);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const button = (name: string) => screen.findByRole('button', { name }) as Promise<HTMLButtonElement>;
const signInButton = () => button('Sign in to CRRT');
const signOutButton = () => button('Sign out of this Storybook');

describe.each([['plain', React.Fragment], ['StrictMode', React.StrictMode]] as const)('panel sign-in and sign-out (%s)', (_mode, Mode) => {
  const panel = () => <Mode><Panel /></Mode>;
  function show() {
    const view = render(panel());
    return (scope: Scope) => { parameters = scope; view.rerender(panel()); };
  }
  async function signIn() {
    const count = windows.length;
    fireEvent.click(await signInButton());
    await waitFor(() => expect(windows).toHaveLength(count + 1));
    // The window navigates after the PKCE digest resolves.
    await waitFor(() => { windows[count].finish(); });
  }

  it('signs out while the check after sign-in is pending and ignores its late result', async () => {
    show();
    const check = deferred();
    onCheck = () => check.promise;
    await signIn();
    const signOut = await signOutButton();
    await waitFor(() => expect(signOut.disabled).toBe(false));
    fireEvent.click(signOut);
    await signInButton();
    expect(deletes).toHaveLength(1);
    expect(getScopedToken(a)).toBeUndefined();

    await act(async () => { check.resolve(ready()); });
    expect(screen.queryByText('Connected to CRRT')).toBeNull();
    expect((await signInButton()).disabled).toBe(false);
  });

  it('finishes signing out when the pending check answers first', async () => {
    show();
    const check = deferred();
    const revoke = deferred();
    onCheck = () => check.promise.then(response => response.clone());
    onDelete = () => revoke.promise;
    await signIn();
    const signOut = await signOutButton();
    await waitFor(() => expect(signOut.disabled).toBe(false));
    fireEvent.click(signOut);
    await act(async () => { check.resolve(ready()); });
    expect((await button('Signing out…')).disabled).toBe(true);
    await act(async () => { revoke.resolve(ended()); });
    expect((await signInButton()).disabled).toBe(false);
    expect(deletes).toHaveLength(1);
    expect(screen.queryByText('Connected to CRRT')).toBeNull();
  });

  it('reports a failed sign-out and retries it while a check never answers', async () => {
    show();
    onCheck = never;
    onDelete = () => new Response(null, { status: 500 });
    await signIn();
    const signOut = await signOutButton();
    await waitFor(() => expect(signOut.disabled).toBe(false));
    fireEvent.click(signOut);
    await screen.findByText('Could not sign out of CRRT. Try again.');
    expect(getScopedToken(a)).toBeDefined();
    onDelete = ended;
    fireEvent.click(await signOutButton());
    await signInButton();
    expect(deletes).toHaveLength(2);
    expect(getScopedToken(a)).toBeUndefined();
  });

  it('signs out of one connection while the check for another never answers', async () => {
    const switchTo = show();
    await signIn();
    await screen.findByText('Connected to CRRT');
    switchTo(b);
    onCheck = url => url.includes(b.connectionId) ? never() : undefined;
    await signIn();
    await signOutButton();
    switchTo(a);
    await screen.findByText('Connected to CRRT');
    fireEvent.click(await signOutButton());
    await signInButton();
    expect(deletes).toEqual([expect.stringContaining(a.connectionId)]);
    expect(getScopedToken(a)).toBeUndefined();
    expect(getScopedToken(b)).toBeDefined();
  });

  it.each([['A to B', a, b], ['B to A', b, a], ['API base', a, preview]])('keeps a pending sign-out on its own connection (%s)', async (_name, from, to) => {
    const switchTo = show();
    switchTo(to);
    await signIn();
    await screen.findByText('Connected to CRRT');
    switchTo(from);
    await signIn();
    await screen.findByText('Connected to CRRT');
    const first = deferred();
    onDelete = () => first.promise;
    fireEvent.click(await signOutButton());

    // The other connection can sign out, then sign in, while the first is pending.
    switchTo(to);
    onDelete = ended;
    const other = await signOutButton();
    expect(other.disabled).toBe(false);
    fireEvent.click(other);
    await signIn();
    await screen.findByText('Connected to CRRT');
    expect(deletes).toHaveLength(2);

    switchTo(from);
    expect((await button('Signing out…')).disabled).toBe(true);
    await act(async () => { first.resolve(ended()); });
    await signInButton();
    expect(getScopedToken(from)).toBeUndefined();
    expect(getScopedToken(to)).toBeDefined();
  });

  it('visibly disables sign-in on the connection that is signing out', async () => {
    show();
    onCheck = denied;
    await signIn();
    expect((await signInButton()).disabled).toBe(false);
    const revoke = deferred();
    onDelete = () => revoke.promise;
    fireEvent.click(await signOutButton());
    for (const pending of [await signInButton(), await button('Signing out…')]) {
      expect(pending.disabled).toBe(true);
      expect(pending.style.cursor).toBe('not-allowed');
    }
    await act(async () => { revoke.resolve(ended()); });
    expect((await signInButton()).disabled).toBe(false);
  });

  it('keeps an open sign-in on its own connection', async () => {
    const switchTo = show();
    onCheck = url => url.includes(b.connectionId) ? denied() : undefined;
    fireEvent.click(await signInButton());
    await waitFor(() => expect(windows).toHaveLength(1));
    const before = checks.length;
    window.dispatchEvent(new Event('focus'));
    expect(checks).toHaveLength(before);
    expect(screen.getByText('Finish signing in in the CRRT window…')).toBeTruthy();

    // B can sign in, and A finishing afterwards leaves B's own state on screen.
    switchTo(b);
    await signIn();
    await screen.findByText("This CRRT project isn't available to your account.");
    await act(async () => { windows[0].finish(); });
    await waitFor(() => expect(getScopedToken(a)).toBeDefined());
    await screen.findByText("This CRRT project isn't available to your account.");
    expect(screen.queryByText('Connected to CRRT')).toBeNull();
    switchTo(a);
    await screen.findByText('Connected to CRRT');
    onCheck = denied;
    window.dispatchEvent(new Event('focus'));
    await screen.findByText("This CRRT project isn't available to your account.");
  });

  it('shows a closed sign-in only on its own connection', async () => {
    const switchTo = show();
    fireEvent.click(await signInButton());
    await waitFor(() => expect(windows).toHaveLength(1));
    switchTo(b);
    await signInButton();
    windows[0].closed = true;
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 600)); });
    expect(screen.queryByText('Sign-in was closed. Try again.')).toBeNull();
    switchTo(a);
    fireEvent.click(await signInButton());
    await waitFor(() => expect(windows).toHaveLength(2));
    windows[1].closed = true;
    await screen.findByText('Sign-in was closed. Try again.');
    expect((await signInButton()).disabled).toBe(false);
  });

  it('starts one sign-in and one sign-out for a double click', async () => {
    show();
    const start = await signInButton();
    // Both clicks land before React can render the disabled button.
    act(() => { start.click(); start.click(); });
    expect(windows).toHaveLength(1);
    await waitFor(() => { windows[0].finish(); });
    await screen.findByText('Connected to CRRT');
    const end = await signOutButton();
    act(() => { end.click(); end.click(); });
    await signInButton();
    expect(deletes).toHaveLength(1);
  });

  it('checks access once per sign-in, including when it replaces a session', async () => {
    show();
    await signInButton();
    onCheck = denied;
    for (let attempt = 0; attempt < 2; attempt++) {
      checks.length = 0;
      await signIn();
      await screen.findByText("This CRRT project isn't available to your account.");
      expect(checks).toHaveLength(1);
    }
  });

  describe.each([['another connection', b], ['the same ID on another API address', preview]])('while %s is on screen', (_name, other) => {
    describe.each(['sign-out', 'sign-in'])("A's %s completing", (action) => {
      /** Start the action on A; the returned function completes it. */
      async function startOnA() {
        if (action === 'sign-in') {
          const { length } = windows;
          fireEvent.click(await signInButton());
          await waitFor(() => expect(windows).toHaveLength(length + 1));
          return () => windows[length].finish();
        }
        await signIn();
        await screen.findByText('Connected to CRRT');
        const revoke = deferred();
        onDelete = () => revoke.promise;
        fireEvent.click(await signOutButton());
        return () => revoke.resolve(ended());
      }
      async function complete(finish: () => void) {
        checks.length = 0;
        onCheck = never;
        await act(async () => { finish(); });
        await waitFor(() => expect(Boolean(getScopedToken(a))).toBe(action === 'sign-in'));
        expect(checks).toEqual([]);
      }

      it('keeps the feedback being typed', async () => {
        const switchTo = show();
        switchTo(other);
        await signIn();
        await screen.findByText('Connected to CRRT');
        switchTo(a);
        const finish = await startOnA();
        showFeedback = true;
        switchTo(other);
        const field = await screen.findByLabelText('Feedback for this component') as HTMLTextAreaElement;
        field.focus();
        fireEvent.change(field, { target: { value: 'half a sentence' } });
        await complete(finish);
        expect(document.activeElement).toBe(field);
        expect(field.value).toBe('half a sentence');
        expect((await signOutButton()).disabled).toBe(false);
      });

      it('keeps the sign-in button and its message', async () => {
        const switchTo = show();
        const finish = await startOnA();
        switchTo(other);
        vi.mocked(window.open).mockReturnValueOnce(null);
        fireEvent.click(await signInButton());
        await screen.findByText('Allow popups for this Storybook, then sign in again.');
        await complete(finish);
        expect(screen.getByText('Allow popups for this Storybook, then sign in again.')).toBeTruthy();
        expect((await signInButton()).disabled).toBe(false);
      });
    });
  });
});
