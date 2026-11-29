import React, { useEffect, useMemo, useState } from 'react';
import {
  LayoutDashboard,
  Library,
  TerminalSquare,
  GitBranch,
  Database,
  FlaskConical,
  History,
  ClipboardCheck,
  BarChart3,
  ShieldAlert,
  Cpu,
  Sparkles,
  Rocket,
  DollarSign,
  FileSpreadsheet,
  Users,
  ScrollText,
  Settings,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  Bell,
  Sun,
  Moon,
  ChevronDown,
  LogOut,
  Plus,
  Menu,
  X,
} from 'lucide-react';
import type { NavPageId, PublicUser } from '../shared/types';
import type { WorkspaceStatePayload, WorkspaceSummary } from '../lib/api';
import { Button, Input, Modal, cn, formatDateShort } from './ui/Primitives';

interface NavItemDef {
  id: NavPageId;
  label: string;
  section: string;
  icon: React.ComponentType<{ className?: string }>;
}

export const NAV_ITEMS: NavItemDef[] = [
  { id: 'overview', label: 'Overview Dashboard', section: 'Workspace', icon: LayoutDashboard },
  { id: 'prompt-library', label: 'Prompt Library', section: 'Development', icon: Library },
  { id: 'prompt-studio', label: 'Prompt Studio', section: 'Development', icon: TerminalSquare },
  { id: 'version-history', label: 'Version History', section: 'Development', icon: GitBranch },
  { id: 'dataset-manager', label: 'Dataset Manager', section: 'Development', icon: Database },
  { id: 'prompt-optimization', label: 'Prompt Optimization', section: 'Development', icon: Sparkles },
  { id: 'experiment-studio', label: 'Experiment Studio', section: 'Evaluation', icon: FlaskConical },
  { id: 'experiment-history', label: 'Experiment History', section: 'Evaluation', icon: History },
  { id: 'evaluation-results', label: 'Evaluation Results', section: 'Evaluation', icon: ClipboardCheck },
  { id: 'statistical-analysis', label: 'Statistical Analysis', section: 'Evaluation', icon: BarChart3 },
  { id: 'ai-safety-lab', label: 'AI Safety Lab', section: 'Safety', icon: ShieldAlert },
  { id: 'mock-model-lab', label: 'Mock Model Lab', section: 'Safety', icon: Cpu },
  { id: 'deployment-center', label: 'Deployment Center', section: 'Deployment', icon: Rocket },
  { id: 'cost-latency', label: 'Cost & Latency', section: 'Deployment', icon: DollarSign },
  { id: 'reports-exports', label: 'Reports & Exports', section: 'Deployment', icon: FileSpreadsheet },
  { id: 'workspace-management', label: 'Workspace', section: 'Administration', icon: Users },
  { id: 'audit-logs', label: 'Audit Logs', section: 'Administration', icon: ScrollText },
  { id: 'settings', label: 'Settings', section: 'Administration', icon: Settings },
];

const SECTIONS = ['Workspace', 'Development', 'Evaluation', 'Safety', 'Deployment', 'Administration'];

export function AppShell({
  activePage,
  onNavigate,
  user,
  workspaces,
  activeWorkspaceId,
  onSelectWorkspace,
  onCreateWorkspace,
  workspaceState,
  onMarkNotificationsRead,
  onLogout,
  dark,
  onToggleDark,
  children,
}: {
  activePage: NavPageId;
  onNavigate: (page: NavPageId) => void;
  user: PublicUser;
  workspaces: WorkspaceSummary[];
  activeWorkspaceId: string;
  onSelectWorkspace: (wsId: string) => void;
  onCreateWorkspace: (name: string, description: string) => Promise<void>;
  workspaceState: WorkspaceStatePayload | null;
  onMarkNotificationsRead: () => Promise<void>;
  onLogout: () => void;
  dark: boolean;
  onToggleDark: () => void;
  children: React.ReactNode;
}) {
  const [collapsed, setCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [notifOpen, setNotifOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [wsMenuOpen, setWsMenuOpen] = useState(false);
  const [createWsOpen, setCreateWsOpen] = useState(false);
  const [newWsName, setNewWsName] = useState('');
  const [newWsDesc, setNewWsDesc] = useState('');

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen((prev) => !prev);
      }
      if (e.key === 'Escape') {
        setSearchOpen(false);
        setNotifOpen(false);
        setProfileOpen(false);
        setWsMenuOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const currentNav = NAV_ITEMS.find((n) => n.id === activePage) ?? NAV_ITEMS[0];
  const currentWs = workspaces.find((w) => w.id === activeWorkspaceId);
  const unreadCount = (workspaceState?.notifications ?? []).filter((n) => !n.read).length;

  const searchResults = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const pages = NAV_ITEMS.filter(
      (item) => !q || item.label.toLowerCase().includes(q) || item.section.toLowerCase().includes(q)
    ).map((item) => ({
      kind: 'Page',
      title: item.label,
      subtitle: item.section,
      onSelect: () => {
        onNavigate(item.id);
        setSearchOpen(false);
        setSearchQuery('');
      },
    }));

    const prompts = (workspaceState?.prompts ?? [])
      .filter((p) => !q || p.name.toLowerCase().includes(q) || p.category.toLowerCase().includes(q))
      .slice(0, 5)
      .map((p) => ({
        kind: 'Prompt',
        title: p.name,
        subtitle: `${p.category} · v${p.latestVersionNumber}`,
        onSelect: () => {
          onNavigate('prompt-studio');
          setSearchOpen(false);
          setSearchQuery('');
        },
      }));

    const experiments = (workspaceState?.experiments ?? [])
      .filter((e) => !q || e.name.toLowerCase().includes(q) || e.status.toLowerCase().includes(q))
      .slice(0, 5)
      .map((e) => ({
        kind: 'Experiment',
        title: e.name,
        subtitle: `${e.status} · ${e.datasetSplit} split`,
        onSelect: () => {
          onNavigate('evaluation-results');
          setSearchOpen(false);
          setSearchQuery('');
        },
      }));

    const datasets = (workspaceState?.datasets ?? [])
      .filter((d) => !q || d.name.toLowerCase().includes(q) || d.taskType.toLowerCase().includes(q))
      .slice(0, 5)
      .map((d) => ({
        kind: 'Dataset',
        title: d.name,
        subtitle: `${d.itemCount} items · ${d.taskType}`,
        onSelect: () => {
          onNavigate('dataset-manager');
          setSearchOpen(false);
          setSearchQuery('');
        },
      }));

    return q ? [...prompts, ...experiments, ...datasets, ...pages].slice(0, 14) : pages.slice(0, 10);
  }, [searchQuery, workspaceState, onNavigate]);

  const sidebarContent = (
    <div className="flex flex-col h-full bg-white dark:bg-slate-900 border-r border-slate-200 dark:border-slate-800">
      <div className="h-14 px-3.5 flex items-center justify-between border-b border-slate-200 dark:border-slate-800 shrink-0">
        <button
          type="button"
          onClick={() => onNavigate('overview')}
          className="flex items-center gap-2.5 min-w-0 cursor-pointer"
        >
          <div className="w-7 h-7 rounded bg-indigo-600 flex items-center justify-center text-white font-display font-bold text-xs shrink-0">
            PL
          </div>
          {!collapsed && (
            <span className="font-display font-semibold text-sm tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap truncate">
              PromptLab AI
            </span>
          )}
        </button>
        <button
          type="button"
          onClick={() => setCollapsed((c) => !c)}
          title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          className="hidden lg:flex p-1.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 rounded hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
        >
          {collapsed ? <PanelLeftOpen className="w-4 h-4" /> : <PanelLeftClose className="w-4 h-4" />}
        </button>
        <button
          type="button"
          onClick={() => setMobileMenuOpen(false)}
          className="lg:hidden p-1.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 rounded cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Workspace Selector inside Sidebar */}
      {!collapsed && (
        <div className="p-2.5 border-b border-slate-200 dark:border-slate-800 relative">
          <button
            type="button"
            onClick={() => setWsMenuOpen((o) => !o)}
            className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950/60 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors text-left cursor-pointer"
          >
            <div className="min-w-0">
              <div className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                {currentWs?.name ?? 'Workspace'}
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate capitalize">
                Role: {workspaceState?.currentRole?.replace('_', ' ') ?? 'member'}
              </div>
            </div>
            <ChevronDown className="w-3.5 h-3.5 text-slate-400 shrink-0" />
          </button>

          {wsMenuOpen && (
            <div className="absolute left-2.5 right-2.5 top-full mt-1 z-40 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-md shadow-lg py-1">
              {workspaces.map((ws) => (
                <button
                  key={ws.id}
                  type="button"
                  onClick={() => {
                    onSelectWorkspace(ws.id);
                    setWsMenuOpen(false);
                  }}
                  className={cn(
                    'w-full px-3 py-1.5 text-left text-xs flex items-center justify-between hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer',
                    ws.id === activeWorkspaceId
                      ? 'text-indigo-600 dark:text-indigo-400 font-medium'
                      : 'text-slate-700 dark:text-slate-300'
                  )}
                >
                  <span className="truncate">{ws.name}</span>
                  <span className="text-[10px] text-slate-400 capitalize">{ws.role.replace('_', ' ')}</span>
                </button>
              ))}
              <div className="border-t border-slate-200 dark:border-slate-800 my-1" />
              <button
                type="button"
                onClick={() => {
                  setWsMenuOpen(false);
                  setCreateWsOpen(true);
                }}
                className="w-full px-3 py-1.5 text-left text-xs text-indigo-600 dark:text-indigo-400 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center gap-1.5 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>New Workspace</span>
              </button>
            </div>
          )}
        </div>
      )}

      {/* Navigation Sections */}
      <nav className="flex-1 overflow-y-auto py-3 px-2 space-y-4">
        {SECTIONS.map((section) => {
          const items = NAV_ITEMS.filter((i) => i.section === section);
          return (
            <div key={section}>
              {!collapsed && (
                <div className="px-2.5 mb-1 text-[11px] font-medium text-slate-400 dark:text-slate-500">
                  {section}
                </div>
              )}
              <div className="space-y-0.5">
                {items.map((item) => {
                  const Icon = item.icon;
                  const active = item.id === activePage;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        onNavigate(item.id);
                        setMobileMenuOpen(false);
                      }}
                      title={collapsed ? item.label : undefined}
                      className={cn(
                        'w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-md text-[13px] font-medium transition-colors cursor-pointer whitespace-nowrap',
                        active
                          ? 'bg-indigo-50 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300'
                          : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800/70 hover:text-slate-900 dark:hover:text-slate-100',
                        collapsed && 'justify-center px-0'
                      )}
                    >
                      <Icon className={cn('w-4 h-4 shrink-0', active ? 'text-indigo-600 dark:text-indigo-400' : 'text-slate-400 dark:text-slate-500')} />
                      {!collapsed && <span className="truncate">{item.label}</span>}
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}
      </nav>
    </div>
  );

  return (
    <div className="min-h-screen flex bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100">
      {/* Desktop Sidebar */}
      <aside
        className={cn(
          'hidden lg:block shrink-0 sticky top-0 h-screen transition-[width] duration-150 no-print',
          collapsed ? 'w-14' : 'w-60'
        )}
      >
        {sidebarContent}
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div className="w-64 max-w-[85vw] h-full">{sidebarContent}</div>
          <div
            className="flex-1 bg-slate-950/50"
            onClick={() => setMobileMenuOpen(false)}
          />
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Compact Top Bar */}
        <header className="h-14 sticky top-0 z-30 bg-white/95 dark:bg-slate-900/95 backdrop-blur border-b border-slate-200 dark:border-slate-800 px-4 sm:px-6 flex items-center justify-between gap-4 no-print">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation"
              className="lg:hidden p-1.5 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded cursor-pointer"
            >
              <Menu className="w-4 h-4" />
            </button>
            <div className="flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400 min-w-0 truncate">
              <span className="hidden sm:inline truncate">{currentWs?.name ?? 'Workspace'}</span>
              <span className="hidden sm:inline text-slate-300 dark:text-slate-700">/</span>
              <span className="hidden md:inline text-slate-500 dark:text-slate-400">{currentNav.section}</span>
              <span className="hidden md:inline text-slate-300 dark:text-slate-700">/</span>
              <span className="font-medium text-slate-900 dark:text-slate-100 truncate">
                {currentNav.label}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setSearchOpen(true)}
              className="inline-flex items-center gap-2 px-3 py-1.5 text-xs text-slate-500 dark:text-slate-400 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200/70 dark:hover:bg-slate-700 rounded-md transition-colors cursor-pointer"
            >
              <Search className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Search workspace</span>
              <kbd className="hidden md:inline font-mono text-[10px] text-slate-400 dark:text-slate-500 border border-slate-300 dark:border-slate-600 rounded px-1">
                ⌘K
              </kbd>
            </button>

            <button
              type="button"
              onClick={onToggleDark}
              title={dark ? 'Switch to light theme' : 'Switch to dark theme'}
              className="p-2 text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 rounded-md transition-colors cursor-pointer"
            >
              {dark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>

            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  setNotifOpen((o) => !o);
                  setProfileOpen(false);
                }}
                aria-label="Notifications"
                className="relative p-2 text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 rounded-md transition-colors cursor-pointer"
              >
                <Bell className="w-4 h-4" />
                {unreadCount > 0 && (
                  <span className="absolute -top-0.5 -right-0.5 min-w-[16px] h-4 px-1 rounded-full bg-indigo-600 text-white text-[10px] font-mono flex items-center justify-center">
                    {unreadCount}
                  </span>
                )}
              </button>

              {notifOpen && (
                <div className="absolute right-0 top-full mt-2 w-80 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg shadow-xl z-40">
                  <div className="px-4 py-2.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
                    <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                      Notifications
                    </span>
                    {unreadCount > 0 && (
                      <button
                        type="button"
                        onClick={() => void onMarkNotificationsRead()}
                        className="text-[11px] text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer"
                      >
                        Mark all read
                      </button>
                    )}
                  </div>
                  <div className="max-h-72 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
                    {(workspaceState?.notifications ?? []).length === 0 ? (
                      <div className="p-4 text-xs text-slate-500 dark:text-slate-400 text-center">
                        No workspace notifications yet.
                      </div>
                    ) : (
                      (workspaceState?.notifications ?? []).slice(0, 12).map((n) => (
                        <button
                          key={n.id}
                          type="button"
                          onClick={() => {
                            if (n.relatedPage) onNavigate(n.relatedPage);
                            setNotifOpen(false);
                          }}
                          className="w-full text-left px-4 py-2.5 hover:bg-slate-50 dark:hover:bg-slate-800/60 cursor-pointer"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-medium text-slate-900 dark:text-slate-100">
                              {n.title}
                            </span>
                            <span className="text-[10px] font-mono text-slate-400">
                              {formatDateShort(n.createdAt)}
                            </span>
                          </div>
                          <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400 line-clamp-2">
                            {n.message}
                          </p>
                        </button>
                      ))
                    )}
                  </div>
                </div>
              )}
            </div>

            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  setProfileOpen((o) => !o);
                  setNotifOpen(false);
                }}
                className="flex items-center gap-2 pl-2 pr-2.5 py-1 rounded-md border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors cursor-pointer"
              >
                <div className="w-6 h-6 rounded bg-slate-800 dark:bg-slate-700 text-white text-[11px] font-semibold flex items-center justify-center">
                  {user.displayName.slice(0, 2).toUpperCase()}
                </div>
                <span className="hidden sm:inline text-xs font-medium text-slate-700 dark:text-slate-200 max-w-[120px] truncate">
                  {user.displayName}
                </span>
              </button>

              {profileOpen && (
                <div className="absolute right-0 top-full mt-2 w-56 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg shadow-xl py-1 z-40">
                  <div className="px-3.5 py-2 border-b border-slate-100 dark:border-slate-800">
                    <div className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                      {user.displayName}
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                      {user.email}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      onNavigate('settings');
                      setProfileOpen(false);
                    }}
                    className="w-full px-3.5 py-2 text-left text-xs text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center gap-2 cursor-pointer"
                  >
                    <Settings className="w-3.5 h-3.5" />
                    <span>Profile &amp; Settings</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setProfileOpen(false);
                      onLogout();
                    }}
                    className="w-full px-3.5 py-2 text-left text-xs text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 flex items-center gap-2 cursor-pointer"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    <span>Sign Out</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-6 max-w-[1440px] w-full mx-auto">
          {children}
        </main>
      </div>

      {/* Global Search Modal */}
      <Modal open={searchOpen} title="Global Workspace Search" onClose={() => setSearchOpen(false)}>
        <Input
          autoFocus
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder="Search pages, prompts, datasets, or experiments..."
        />
        <div className="mt-3 divide-y divide-slate-100 dark:divide-slate-800 max-h-80 overflow-y-auto">
          {searchResults.length === 0 ? (
            <div className="py-6 text-center text-xs text-slate-500">No matching resources found.</div>
          ) : (
            searchResults.map((res, idx) => (
              <button
                key={`${res.kind}_${res.title}_${idx}`}
                type="button"
                onClick={res.onSelect}
                className="w-full py-2.5 px-2 flex items-center justify-between text-left hover:bg-slate-50 dark:hover:bg-slate-800/70 rounded cursor-pointer"
              >
                <div className="min-w-0">
                  <div className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">
                    {res.title}
                  </div>
                  <div className="text-xs text-slate-500 dark:text-slate-400 truncate">
                    {res.subtitle}
                  </div>
                </div>
                <span className="text-[11px] font-mono text-slate-400 shrink-0 ml-3">{res.kind}</span>
              </button>
            ))
          )}
        </div>
      </Modal>

      {/* New Workspace Modal */}
      <Modal
        open={createWsOpen}
        title="Create Isolated Workspace"
        onClose={() => setCreateWsOpen(false)}
      >
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (!newWsName.trim()) return;
            await onCreateWorkspace(newWsName.trim(), newWsDesc.trim());
            setNewWsName('');
            setNewWsDesc('');
            setCreateWsOpen(false);
          }}
          className="space-y-4"
        >
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
              Workspace Name
            </label>
            <Input
              required
              value={newWsName}
              onChange={(e) => setNewWsName(e.target.value)}
              placeholder="Support AI Evaluation"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
              Description
            </label>
            <Input
              value={newWsDesc}
              onChange={(e) => setNewWsDesc(e.target.value)}
              placeholder="Production evaluation & deployment boundary"
            />
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setCreateWsOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary">
              Create Workspace
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
