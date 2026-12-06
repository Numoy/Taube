import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { WorkspaceBoundary } from '../../src/renderer/app/WorkspaceBoundary';
import { DialogErrorBoundary } from '../../src/renderer/components/LazyDialog';

describe('error boundaries', () => {
  it('derives, logs, and renders WorkspaceBoundary fallback state', () => {
    expect(WorkspaceBoundary.getDerivedStateFromError(new Error('Render crash'))).toEqual({
      error: 'Render crash',
    });
    expect(WorkspaceBoundary.getDerivedStateFromError('non-error')).toEqual({
      error: 'The workspace could not be rendered.',
    });

    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const boundary = new WorkspaceBoundary({ children: 'ok' });
      boundary.componentDidCatch(new Error('boom'), { componentStack: '\n  in App' });
      expect(errorSpy).toHaveBeenCalledTimes(1);

      expect(renderToStaticMarkup(createElement(WorkspaceBoundary, null, 'ready'))).toContain(
        'ready',
      );

      boundary.state = { error: 'Something broke' };
      const html = renderToStaticMarkup(boundary.render());
      expect(html).toContain('BirdSQL could not open this workspace');
      expect(html).toContain('Something broke');
      expect(html).toContain('Reload workspace');
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('derives, logs, and renders DialogErrorBoundary fallback state', () => {
    expect(DialogErrorBoundary.getDerivedStateFromError(new Error('Chunk missing'))).toEqual({
      error: 'Chunk missing',
    });
    expect(DialogErrorBoundary.getDerivedStateFromError(null)).toEqual({
      error: 'The dialog could not be displayed.',
    });

    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const onClose = vi.fn();
      const boundary = new DialogErrorBoundary({ children: 'dialog body', onClose });
      boundary.componentDidCatch(new Error('boom'), { componentStack: '\n  in Dialog' });
      expect(errorSpy).toHaveBeenCalledTimes(1);

      expect(
        renderToStaticMarkup(
          createElement(DialogErrorBoundary, { children: 'dialog body', onClose }),
        ),
      ).toContain('dialog body');

      boundary.state = { error: 'Failed to load dialog' };
      const element = boundary.render() as ReactElement<{
        onClose(): void;
        onRetry(): void;
      }>;
      const html = renderToStaticMarkup(element);
      expect(html).toContain('Dialog unavailable');
      expect(html).toContain('Failed to load dialog');
      expect(html).toContain('Close');
      expect(html).toContain('Retry');

      const setStateSpy = vi.spyOn(boundary, 'setState').mockImplementation(() => undefined);
      element.props.onClose();
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(setStateSpy).not.toHaveBeenCalled();
      element.props.onRetry();
      expect(setStateSpy).toHaveBeenCalledWith({ error: null });
    } finally {
      errorSpy.mockRestore();
    }
  });
});
