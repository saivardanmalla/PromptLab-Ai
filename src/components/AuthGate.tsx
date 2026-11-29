import React, { useEffect, useState } from 'react';
import { ShieldCheck, Lock, Layers, BarChart3, Sun, Moon } from 'lucide-react';
import { toast } from 'sonner';
import { authApi, setAuthToken } from '../lib/api';
import type { PublicUser } from '../shared/types';
import { Button, Input } from './ui/Primitives';

export function AuthGate({
  dark,
  onToggleDark,
  onAuthenticated,
}: {
  dark: boolean;
  onToggleDark: () => void;
  onAuthenticated: (user: PublicUser, workspaceId: string | null) => void;
}) {
  const [loadingStatus, setLoadingStatus] = useState(true);
  const [initialized, setInitialized] = useState(true);
  const [geminiConfigured, setGeminiConfigured] = useState(false);
  const [mode, setMode] = useState<'bootstrap' | 'login' | 'register'>('login');

  const [email, setEmail] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [workspaceName, setWorkspaceName] = useState('PromptLab Enterprise');
  const [loadDemoDatasets, setLoadDemoDatasets] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    authApi
      .status()
      .then((s) => {
        setInitialized(s.initialized);
        setGeminiConfigured(s.geminiConfigured);
        if (!s.initialized) {
          setMode('bootstrap');
          setDisplayName('Workspace Owner');
        }
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : 'Unable to reach PromptLab AI server.');
      })
      .finally(() => setLoadingStatus(false));
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      if (mode === 'bootstrap') {
        const res = await authApi.bootstrap({
          email,
          displayName,
          password,
          workspaceName,
          loadDemoDatasets,
        });
        setAuthToken(res.token);
        toast.success('Workspace Owner initialized and signed in.');
        onAuthenticated(res.user, res.workspaceId);
      } else if (mode === 'register') {
        const res = await authApi.register({
          email,
          displayName,
          password,
          workspaceName: workspaceName || undefined,
        });
        setAuthToken(res.token);
        toast.success('Account and isolated workspace created.');
        onAuthenticated(res.user, res.workspaceId);
      } else {
        const res = await authApi.login({ email, password });
        setAuthToken(res.token);
        toast.success(`Signed in as ${res.user.displayName}`);
        onAuthenticated(res.user, res.workspaceId);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex flex-col">
      <header className="h-14 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-6 flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <div className="w-7 h-7 rounded bg-indigo-600 flex items-center justify-center text-white font-display font-bold text-xs">
            PL
          </div>
          <span className="font-display font-semibold text-sm text-slate-900 dark:text-slate-100 whitespace-nowrap">
            PromptLab AI
          </span>
        </div>
        <button
          type="button"
          onClick={onToggleDark}
          className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white px-2.5 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 cursor-pointer"
        >
          {dark ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
          <span>{dark ? 'Light theme' : 'Dark theme'}</span>
        </button>
      </header>

      <main className="flex-1 flex items-center justify-center px-6 py-10">
        <div className="w-full max-w-4xl grid grid-cols-1 lg:grid-cols-12 gap-8 items-stretch">
          <div className="lg:col-span-6 flex flex-col justify-between bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-8">
            <div>
              <div className="text-xs font-medium text-indigo-600 dark:text-indigo-400">
                LLMOps Experimentation Platform
              </div>
              <h1 className="mt-2 text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-50">
                Prove prompt improvements with statistical rigor
              </h1>
              <p className="mt-3 text-sm leading-relaxed text-slate-600 dark:text-slate-400">
                PromptLab AI replaces ad-hoc prompt editing with immutable versioning, locked hold-out
                datasets, clustered paired bootstrap inference, adversarial safety labs, and regression-gated
                deployment workflows.
              </p>

              <div className="mt-8 space-y-4">
                <div className="flex items-start gap-3">
                  <BarChart3 className="w-4 h-4 mt-0.5 text-indigo-600 dark:text-indigo-400 shrink-0" />
                  <div>
                    <div className="text-sm font-medium text-slate-900 dark:text-slate-100">
                      Paired Bootstrap &amp; McNemar Inference
                    </div>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      Item-clustered confidence intervals, Holm-Bonferroni correction, and strict practical effect thresholds.
                    </p>
                  </div>
                </div>
                <div className="flex items-start gap-3">
                  <ShieldCheck className="w-4 h-4 mt-0.5 text-indigo-600 dark:text-indigo-400 shrink-0" />
                  <div>
                    <div className="text-sm font-medium text-slate-900 dark:text-slate-100">
                      Defensive Safety Lab &amp; Regression Gate
                    </div>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      10-category synthetic canary probes, non-inferiority CI checks, and human-approved releases.
                    </p>
                  </div>
                </div>
                <div className="flex items-start gap-3">
                  <Layers className="w-4 h-4 mt-0.5 text-indigo-600 dark:text-indigo-400 shrink-0" />
                  <div>
                    <div className="text-sm font-medium text-slate-900 dark:text-slate-100">
                      Server-Side Gemini &amp; Offline Mock Lab
                    </div>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      {geminiConfigured
                        ? 'Server-side Gemini API is active alongside deterministic offline mock models.'
                        : 'Deterministic offline mock models are ready immediately; attach GEMINI_API_KEY on the server for live Gemini runs.'}
                    </p>
                  </div>
                </div>
              </div>
            </div>

            <div className="mt-8 pt-4 border-t border-slate-200 dark:border-slate-800 flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
              <Lock className="w-3.5 h-3.5 shrink-0" />
              <span>Server-enforced RBAC · Scrypt password hashing · Isolated workspace persistence</span>
            </div>
          </div>

          <div className="lg:col-span-6 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-8 flex flex-col justify-center">
            {loadingStatus ? (
              <div className="space-y-3 animate-pulse">
                <div className="h-5 bg-slate-200 dark:bg-slate-800 rounded w-1/2" />
                <div className="h-9 bg-slate-200 dark:bg-slate-800 rounded" />
                <div className="h-9 bg-slate-200 dark:bg-slate-800 rounded" />
                <div className="h-10 bg-slate-200 dark:bg-slate-800 rounded w-1/3" />
              </div>
            ) : (
              <>
                {initialized && (
                  <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-md mb-6">
                    <button
                      type="button"
                      onClick={() => {
                        setMode('login');
                        setError(null);
                      }}
                      className={`flex-1 py-1.5 text-xs font-medium rounded transition-colors cursor-pointer ${
                        mode === 'login'
                          ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                      }`}
                    >
                      Sign In
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setMode('register');
                        setError(null);
                      }}
                      className={`flex-1 py-1.5 text-xs font-medium rounded transition-colors cursor-pointer ${
                        mode === 'register'
                          ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                      }`}
                    >
                      Create Account
                    </button>
                  </div>
                )}

                <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-50">
                  {mode === 'bootstrap'
                    ? 'Initialize Workspace Owner'
                    : mode === 'register'
                      ? 'Create an account'
                      : 'Sign in to PromptLab AI'}
                </h2>
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                  {mode === 'bootstrap'
                    ? 'First-run setup: claim the Workspace Owner role with your chosen credentials.'
                    : mode === 'register'
                      ? 'Provisions a personal isolated workspace with Workspace Owner permissions.'
                      : 'Enter your workspace credentials to continue.'}
                </p>

                {error && (
                  <div className="mt-4 p-3 rounded-md border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 text-xs text-red-700 dark:text-red-300">
                    {error}
                  </div>
                )}

                <form onSubmit={handleSubmit} className="mt-5 space-y-4">
                  {(mode === 'bootstrap' || mode === 'register') && (
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                        Full Name
                      </label>
                      <Input
                        type="text"
                        required
                        value={displayName}
                        onChange={(e) => setDisplayName(e.target.value)}
                        placeholder="Alex Rivera"
                      />
                    </div>
                  )}

                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Work Email
                    </label>
                    <Input
                      type="email"
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="engineer@company.com"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Password {mode !== 'login' && '(min 8 characters)'}
                    </label>
                    <Input
                      type="password"
                      required
                      minLength={mode === 'login' ? 1 : 8}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="••••••••••••"
                    />
                  </div>

                  {(mode === 'bootstrap' || mode === 'register') && (
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                        Workspace Name
                      </label>
                      <Input
                        type="text"
                        required
                        value={workspaceName}
                        onChange={(e) => setWorkspaceName(e.target.value)}
                        placeholder="PromptLab Enterprise"
                      />
                    </div>
                  )}

                  {mode === 'bootstrap' && (
                    <label className="flex items-start gap-2.5 pt-1 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={loadDemoDatasets}
                        onChange={(e) => setLoadDemoDatasets(e.target.checked)}
                        className="mt-0.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                      />
                      <span className="text-xs text-slate-600 dark:text-slate-400">
                        Load the 5 clearly labelled demonstration datasets (Support Triage, Sentiment, JSON Extraction, Q&amp;A, AI Safety) with deterministic 60/20/20 splits.
                      </span>
                    </label>
                  )}

                  <Button type="submit" variant="primary" disabled={submitting} className="w-full mt-2">
                    {submitting
                      ? 'Authenticating...'
                      : mode === 'bootstrap'
                        ? 'Create Workspace Owner'
                        : mode === 'register'
                          ? 'Create Account'
                          : 'Sign In'}
                  </Button>
                </form>
              </>
            )}
          </div>
        </div>
      </main>
    </div>
  );
}
