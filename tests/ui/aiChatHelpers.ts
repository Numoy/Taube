import type { Page } from '@playwright/test';
import { expect } from './fixture';
import type { AiChatRequest, AiChatResponse, AiProvider } from '../../src/shared/ai';

export interface ChatFixture {
  executed: string[];
  copied: string[];
  aiChatRequests: { requestId: string; provider: AiProvider; request: AiChatRequest }[];
  setAssistantReady(): void;
  setAiChatResponse(value: Partial<AiChatResponse>): void;
  holdAiChat(): void;
  releaseAiChat(value?: Partial<AiChatResponse>): void;
  emitAiChatDelta(text: string, requestId?: string): void;
  setLateAiChatCancel(value: boolean): void;
  getAiChatCancels(): number;
  emitMenuAction(id: string): void;
}

export interface ChatHost {
  __fieldworkTest: ChatFixture;
  __TAURI_INTERNALS__: {
    invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
  };
}

export const panel = (page: Page) => page.getByRole('region', { name: 'AI chat', exact: true });

export const completionNotice = (page: Page) =>
  panel(page).locator('[aria-live="polite"][aria-atomic="true"]');

export async function ready(page: Page) {
  await page.evaluate(() => (window as unknown as ChatHost).__fieldworkTest.setAssistantReady());
  await expect(panel(page)).toBeVisible();
}

export async function send(page: Page, prompt: string) {
  await panel(page).getByRole('textbox', { name: 'AI chat message' }).fill(prompt);
  await panel(page).getByRole('button', { name: 'Send AI message' }).click();
}
