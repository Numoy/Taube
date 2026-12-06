import {
  useEffect,
  useRef,
  useState,
  type HTMLAttributes,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import type { ProjectWorkspace } from '../../shared/types';
import { readStorage, removeStorage, writeStorage } from '../components/storage';

type ExplorerView = 'database' | 'history';
type RightPane = 'ai' | 'files' | 'structure';
type PaneVisibility = { sidebar: boolean; right: RightPane | null; results: boolean | null };

const splitters = {
  sidebar: {
    label: 'Resize database explorer',
    min: 210,
    max: 520,
    increase: 'ArrowRight',
    decrease: 'ArrowLeft',
    step: 20,
  },
  services: {
    label: 'Resize Services tree',
    min: 160,
    max: 400,
    increase: 'ArrowRight',
    decrease: 'ArrowLeft',
    step: 20,
  },
  ai: {
    label: 'Resize AI chat',
    min: 280,
    max: 680,
    increase: 'ArrowLeft',
    decrease: 'ArrowRight',
    step: 20,
  },
  editor: {
    label: 'Resize query results',
    min: 22,
    max: 75,
    increase: 'ArrowDown',
    decrease: 'ArrowUp',
    step: 5,
  },
};
type Splitter = keyof typeof splitters;

function clamp(pane: Splitter, size: number) {
  const { min, max } = splitters[pane];
  return Math.max(min, Math.min(max, size));
}

export function useWorkbenchLayout({
  queryOpensDock,
  monitorOpensDock,
}: {
  queryOpensDock: boolean;
  monitorOpensDock: boolean;
}) {
  const workbench = useRef<HTMLDivElement>(null);
  const [sizes, setSizes] = useState(() => ({
    sidebar: 290,
    services: 248,
    editor: 60,
    ai: clamp('ai', Number(readStorage('birdsql-ai-width')) || 380),
  }));
  const [viewportWidth, setViewportWidth] = useState(window.innerWidth);
  const [sidebar, setSidebar] = useState<ExplorerView>('database');
  const [sidebarVisible, setSidebarVisible] = useState(true);
  const [rightPanel, setRightPanel] = useState<RightPane | null>(() =>
    readStorage('birdsql-ai-panel') === 'hidden' ? null : 'ai',
  );
  const [servicesTreeVisible, setServicesTreeVisible] = useState(true);
  const [resultsOverride, setResultsVisible] = useState<boolean | null>(null);
  const [maximizedLayout, setMaximizedLayout] = useState<PaneVisibility | null>(null);
  const sidebarFits = (width: number) => rightPanel !== 'ai' || width >= sizes.ai + 650;

  const aiSize = useRef(sizes.ai);
  aiSize.current = sizes.ai;
  useEffect(() => {
    const resize = () => setViewportWidth(window.innerWidth);
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, []);
  useEffect(() => {
    writeStorage('birdsql-ai-panel', rightPanel === 'ai' ? 'visible' : 'hidden');
  }, [rightPanel]);

  function restoreProjectLayout(project: Pick<ProjectWorkspace, 'id' | 'sidebarWidth'>) {
    const visibility = readStorage(`birdsql-services-view:${project.id}`);
    setResultsVisible(visibility === 'shown' ? true : visibility === 'hidden' ? false : null);
    setMaximizedLayout(null);
    setSizes((current) => ({ ...current, sidebar: project.sidebarWidth ?? 290 }));
  }

  function chooseServicesVisibility(visible: boolean | null, projectId: string | undefined) {
    if (projectId !== undefined) {
      const key = `birdsql-services-view:${projectId}`;
      if (visible === null) removeStorage(key);
      else writeStorage(key, visible ? 'shown' : 'hidden');
    }
    setMaximizedLayout((current) => current && { ...current, results: visible });
    setResultsVisible(visible);
  }

  function toggleMaximized() {
    if (maximizedLayout) {
      setSidebarVisible(maximizedLayout.sidebar);
      setRightPanel(maximizedLayout.right);
      setResultsVisible(maximizedLayout.results);
      setMaximizedLayout(null);
    } else {
      setMaximizedLayout({ sidebar: sidebarVisible, right: rightPanel, results: resultsOverride });
      setSidebarVisible(false);
      setRightPanel(null);
      setResultsVisible(false);
    }
  }

  function focusPaneControl(selector: string) {
    const previousFocus = document.activeElement;
    requestAnimationFrame(() => {
      if (document.activeElement === previousFocus || document.activeElement === document.body) {
        workbench.current
          ?.querySelector<HTMLButtonElement>(selector)
          ?.focus({ preventScroll: true });
      }
    });
  }

  function hideExplorer() {
    setSidebarVisible(false);
    focusPaneControl('.explorer-toggle');
  }

  function hideRightPane() {
    setRightPanel(null);
    focusPaneControl(
      rightPanel === 'ai' ? '.ai-chat-toggle' : '.right-pane-controls .action-menu > button',
    );
  }

  function revealSidebar(kind: ExplorerView, toggle = false) {
    const fits = sidebarFits(window.innerWidth);
    const visible = !toggle || sidebar !== kind || !sidebarVisible || !fits;
    if (visible && !fits) setRightPanel(null);
    setSidebar(kind);
    setSidebarVisible(visible);
  }

  function updateSize(pane: Splitter, measure: (previous: number) => number, persist = true) {
    setSizes((current) => {
      const next = clamp(pane, measure(current[pane]));
      if (pane === 'ai') {
        aiSize.current = next;
        if (persist) writeStorage('birdsql-ai-width', String(next));
      }
      return next === current[pane] ? current : { ...current, [pane]: next };
    });
  }

  function resize(event: ReactPointerEvent<HTMLElement>, pane: Splitter) {
    if (event.button !== 0) return;
    const element = event.currentTarget;
    element.setPointerCapture(event.pointerId);
    const bounds = element.parentElement!.getBoundingClientRect();
    const move = (pointer: PointerEvent) => {
      let size = pointer.clientX - bounds.left;
      if (pane === 'ai') size = bounds.right - pointer.clientX;
      if (pane === 'editor')
        size = ((pointer.clientY - bounds.top) / Math.max(1, bounds.height)) * 100;
      updateSize(pane, () => size, false);
    };
    const stop = () => {
      if (pane === 'ai') writeStorage('birdsql-ai-width', String(aiSize.current));
      if (element.hasPointerCapture(event.pointerId))
        element.releasePointerCapture(event.pointerId);
      element.removeEventListener('pointermove', move);
      element.removeEventListener('pointerup', stop);
      element.removeEventListener('pointercancel', stop);
      element.removeEventListener('lostpointercapture', stop);
    };
    element.addEventListener('pointermove', move);
    element.addEventListener('pointerup', stop);
    element.addEventListener('pointercancel', stop);
    element.addEventListener('lostpointercapture', stop);
  }

  function divider(pane: Splitter): HTMLAttributes<HTMLDivElement> {
    const { min, max, label, increase, decrease, step } = splitters[pane];
    return {
      role: 'separator',
      'aria-label': label,
      'aria-orientation': pane === 'editor' ? 'horizontal' : 'vertical',
      'aria-valuemin': min,
      'aria-valuemax': max,
      'aria-valuenow': sizes[pane],
      tabIndex: 0,
      onPointerDown: (event) => resize(event, pane),
      onKeyDown: (event) => {
        if (event.key !== increase && event.key !== decrease) return;
        event.preventDefault();
        const delta = event.key === increase ? step : -step;
        const displayed =
          pane === 'sidebar'
            ? event.currentTarget.previousElementSibling?.getBoundingClientRect().width
            : undefined;
        updateSize(pane, (previous) => (displayed ?? previous) + delta);
      },
    };
  }

  return {
    workbench,
    sizes,
    sidebar,
    showSidebar: sidebarVisible && sidebarFits(viewportWidth),
    rightPanel,
    toggleRightPane: (pane: RightPane) =>
      setRightPanel((current) => (current === pane ? null : pane)),
    focusPaneControl,
    hideExplorer,
    hideRightPane,
    revealSidebar,
    divider,
    restoreProjectLayout,
    servicesTreeVisible,
    setServicesTreeVisible,
    resultsOverride,
    setResultsVisible,
    chooseServicesVisibility,
    resultsVisible: (monitorOpensDock && !maximizedLayout) || (resultsOverride ?? queryOpensDock),
    maximized: !!maximizedLayout,
    toggleMaximized,
  };
}
