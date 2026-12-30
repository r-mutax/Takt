import type { ExecutionMode } from '../../../../src/core-api.js';
import {
  MAX_USER_MESSAGE_CHARS,
  isExecutionMode,
  type HostToWebviewMessage,
  type PendingConfirmationView,
  type SessionStateSnapshot,
  type TimelineItem,
  type WebviewToHostMessage,
} from '../protocol.js';
import { formatConfirmationCard } from './confirm-format.js';

interface VsCodeApi {
  postMessage(message: WebviewToHostMessage): void;
  getState<T = unknown>(): T | undefined;
  setState<T = unknown>(state: T): void;
}

declare function acquireVsCodeApi(): VsCodeApi;

interface AssistantSegment {
  readonly kind: 'text' | 'code';
  readonly text: string;
  readonly language?: string;
}

const FENCE_OPEN_RE = /^```([a-zA-Z0-9._+-]*)\s*$/;
const FENCE_CLOSE_RE = /^```\s*$/;

/** Splits assistant markdown text into plain text segments and fenced code blocks without HTML parsing. */
function parseAssistantSegments(rawText: string): AssistantSegment[] {
  const lines = rawText.replace(/\r\n?/g, '\n').split('\n');
  const segments: AssistantSegment[] = [];
  let textLines: string[] = [];
  let codeLines: string[] = [];
  let inFence = false;
  let fenceLang = '';

  const flushText = (): void => {
    if (textLines.length === 0) {
      return;
    }
    const joined = textLines.join('\n').trim();
    textLines = [];
    if (joined.length > 0) {
      segments.push({ kind: 'text', text: joined });
    }
  };

  const flushCode = (): void => {
    const joined = codeLines.join('\n');
    codeLines = [];
    segments.push({
      kind: 'code',
      text: joined,
      ...(fenceLang ? { language: fenceLang } : {}),
    });
    fenceLang = '';
  };

  for (const line of lines) {
    if (!inFence) {
      const openMatch = FENCE_OPEN_RE.exec(line);
      if (openMatch) {
        flushText();
        inFence = true;
        fenceLang = openMatch[1] ?? '';
        continue;
      }
      textLines.push(line);
    } else if (FENCE_CLOSE_RE.test(line)) {
      flushCode();
      inFence = false;
    } else {
      codeLines.push(line);
    }
  }

  if (inFence) {
    flushCode();
  } else {
    flushText();
  }

  if (segments.length === 0 && rawText.trim().length > 0) {
    segments.push({ kind: 'text', text: rawText.trim() });
  }

  return segments;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isHostMessage(value: unknown): value is HostToWebviewMessage {
  return isRecord(value) && typeof value.type === 'string';
}

function createTextElement<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  text: string,
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (className) {
    el.className = className;
  }
  el.textContent = text;
  return el;
}

function clearChildren(element: HTMLElement): void {
  while (element.firstChild) {
    element.removeChild(element.firstChild);
  }
}

function formatStepText(state: SessionStateSnapshot): string {
  if (state.activeOperation === 'cancelling') {
    return 'Cancelling operation...';
  }
  if (state.activeOperation === 'compact' || state.stepStatus?.phase === 'compact') {
    return 'Compacting conversation history...';
  }
  if (state.stepStatus) {
    return `Step ${state.stepStatus.step}/${state.stepStatus.maxSteps} · Thinking...`;
  }
  if (state.activeOperation === 'turn') {
    return 'Running...';
  }
  return '';
}

function main(): void {
  const root = document.getElementById('app');
  if (!root) {
    return;
  }

  const vscode: VsCodeApi =
    typeof acquireVsCodeApi === 'function'
      ? acquireVsCodeApi()
      : {
          postMessage: () => undefined,
          getState: () => undefined,
          setState: () => undefined,
        };

  let currentState: SessionStateSnapshot | null = null;
  const submittedConfirmIds = new Set<string>();

  // Shell DOM built strictly via document.createElement and textContent.
  const shell = document.createElement('div');
  shell.className = 'takt-shell';

  // Header
  const header = document.createElement('header');
  header.className = 'takt-header';

  const headerTop = document.createElement('div');
  headerTop.className = 'takt-header-top';
  const workspaceEl = createTextElement(
    'div',
    'takt-workspace',
    'Loading Takt...',
  );
  const modelEl = createTextElement('span', 'takt-model-badge', '');
  headerTop.append(workspaceEl, modelEl);

  const budgetRow = document.createElement('div');
  budgetRow.className = 'takt-budget-row';
  const budgetLabel = createTextElement('span', 'takt-budget-label', '0 / 0 (0%)');
  const budgetTrack = document.createElement('div');
  budgetTrack.className = 'takt-budget-track';
  const budgetFill = document.createElement('div');
  budgetFill.className = 'takt-budget-fill';
  budgetTrack.appendChild(budgetFill);
  budgetRow.append(budgetLabel, budgetTrack);

  const controlsRow = document.createElement('div');
  controlsRow.className = 'takt-controls-row';

  const modeGroup = document.createElement('label');
  modeGroup.className = 'takt-select-group';
  modeGroup.appendChild(createTextElement('span', 'takt-control-label', 'Mode'));
  const modeSelect = document.createElement('select');
  modeSelect.className = 'takt-select';
  modeSelect.setAttribute('aria-label', 'Execution mode');
  const modes: readonly ExecutionMode[] = ['default', 'no-exec', 'readonly'];
  for (const mode of modes) {
    const opt = document.createElement('option');
    opt.value = mode;
    opt.textContent = mode;
    modeSelect.appendChild(opt);
  }
  modeGroup.appendChild(modeSelect);

  const presetGroup = document.createElement('label');
  presetGroup.className = 'takt-select-group';
  presetGroup.appendChild(
    createTextElement('span', 'takt-control-label', 'Preset'),
  );
  const presetSelect = document.createElement('select');
  presetSelect.className = 'takt-select';
  presetSelect.setAttribute('aria-label', 'Prompt preset');
  presetGroup.appendChild(presetSelect);

  const actionButtons = document.createElement('div');
  actionButtons.className = 'takt-header-actions';
  const compactButton = createTextElement(
    'button',
    'takt-btn takt-btn-secondary',
    '/compact',
  );
  compactButton.type = 'button';
  compactButton.title = 'Compact conversation history';

  const clearButton = createTextElement(
    'button',
    'takt-btn takt-btn-secondary',
    '/clear',
  );
  clearButton.type = 'button';
  clearButton.title = 'Clear conversation history';
  actionButtons.append(compactButton, clearButton);

  controlsRow.append(modeGroup, presetGroup, actionButtons);
  header.append(headerTop, budgetRow, controlsRow);

  // Banners
  const bannerStack = document.createElement('div');
  bannerStack.className = 'takt-banner-stack';

  // Timeline
  const timelineContainer = document.createElement('main');
  timelineContainer.className = 'takt-timeline';
  timelineContainer.setAttribute('aria-live', 'polite');

  const stepStatusBar = document.createElement('div');
  stepStatusBar.className = 'takt-step-status hidden';

  // Confirmations
  const confirmationsSection = document.createElement('section');
  confirmationsSection.className = 'takt-confirmations hidden';
  confirmationsSection.setAttribute('aria-label', 'Pending Confirmations');

  // Composer
  const composer = document.createElement('footer');
  composer.className = 'takt-composer';

  const promptInput = document.createElement('textarea');
  promptInput.className = 'takt-input';
  promptInput.rows = 3;
  promptInput.placeholder = 'Ask Takt to inspect, edit, or explain...';
  promptInput.setAttribute('aria-label', 'Prompt input');

  const composerFooter = document.createElement('div');
  composerFooter.className = 'takt-composer-footer';
  const composerHint = createTextElement(
    'span',
    'takt-composer-hint',
    'Enter to send · Shift+Enter for newline',
  );

  const composerButtons = document.createElement('div');
  composerButtons.className = 'takt-composer-buttons';
  const cancelButton = createTextElement(
    'button',
    'takt-btn takt-btn-danger hidden',
    'Cancel',
  );
  cancelButton.type = 'button';
  const sendButton = createTextElement(
    'button',
    'takt-btn takt-btn-primary',
    'Send',
  );
  sendButton.type = 'button';
  composerButtons.append(cancelButton, sendButton);
  composerFooter.append(composerHint, composerButtons);

  composer.append(promptInput, composerFooter);

  shell.append(
    header,
    bannerStack,
    timelineContainer,
    stepStatusBar,
    confirmationsSection,
    composer,
  );
  clearChildren(root);
  root.appendChild(shell);

  const post = (message: WebviewToHostMessage): void => {
    vscode.postMessage(message);
  };

  const renderTimelineItem = (item: TimelineItem): HTMLElement => {
    switch (item.kind) {
      case 'user': {
        const card = document.createElement('article');
        card.className = 'takt-msg takt-msg-user';
        card.appendChild(createTextElement('div', 'takt-msg-role', 'You'));
        card.appendChild(createTextElement('div', 'takt-msg-body', item.text));
        return card;
      }

      case 'assistant': {
        const card = document.createElement('article');
        card.className = 'takt-msg takt-msg-assistant';
        card.appendChild(createTextElement('div', 'takt-msg-role', 'Takt'));

        const body = document.createElement('div');
        body.className = 'takt-msg-body';
        const segments = parseAssistantSegments(item.text);
        if (segments.length === 0) {
          body.appendChild(createTextElement('p', 'takt-paragraph', '(empty response)'));
        } else {
          for (const segment of segments) {
            if (segment.kind === 'code') {
              const block = document.createElement('div');
              block.className = 'takt-code-block';
              if (segment.language) {
                block.appendChild(
                  createTextElement('div', 'takt-code-lang', segment.language),
                );
              }
              const pre = document.createElement('pre');
              pre.className = 'takt-code-pre';
              const code = document.createElement('code');
              code.textContent = segment.text;
              pre.appendChild(code);
              block.appendChild(pre);
              body.appendChild(block);
            } else {
              body.appendChild(
                createTextElement('p', 'takt-paragraph', segment.text),
              );
            }
          }
        }
        card.appendChild(body);

        const metaParts = [
          `${item.steps}/${item.maxSteps} steps`,
          `${item.turnUsage.totalTokens.toLocaleString()} tokens`,
        ];
        if (item.stopReason !== 'completed') {
          metaParts.push(`stopped: ${item.stopReason}`);
        }
        card.appendChild(
          createTextElement('div', 'takt-msg-meta', metaParts.join(' · ')),
        );
        return card;
      }

      case 'tool_call': {
        const details = document.createElement('details');
        details.className = 'takt-tool-item takt-tool-call';
        const summary = document.createElement('summary');
        summary.className = 'takt-tool-summary';
        summary.appendChild(
          createTextElement('span', 'takt-tool-badge', 'CALL'),
        );
        summary.appendChild(
          createTextElement('span', 'takt-tool-name', item.toolName),
        );
        summary.appendChild(
          createTextElement('span', 'takt-tool-preview', item.summary),
        );
        details.appendChild(summary);
        details.appendChild(
          createTextElement('pre', 'takt-tool-output', item.summary),
        );
        return details;
      }

      case 'tool_result': {
        const details = document.createElement('details');
        details.className = `takt-tool-item ${item.ok ? 'takt-tool-ok' : 'takt-tool-err'}`;
        const summary = document.createElement('summary');
        summary.className = 'takt-tool-summary';
        summary.appendChild(
          createTextElement(
            'span',
            `takt-tool-badge ${item.ok ? 'ok' : 'err'}`,
            item.ok ? 'OK' : 'ERR',
          ),
        );
        summary.appendChild(
          createTextElement('span', 'takt-tool-name', item.toolName),
        );
        if (item.truncated) {
          summary.appendChild(
            createTextElement('span', 'takt-tool-truncated', 'truncated'),
          );
        }
        details.appendChild(summary);
        details.appendChild(
          createTextElement(
            'pre',
            'takt-tool-output',
            item.output || '(no output)',
          ),
        );
        return details;
      }

      case 'notice': {
        const notice = createTextElement(
          'div',
          `takt-notice takt-notice-${item.level}`,
          item.text,
        );
        return notice;
      }
    }
  };

  const renderConfirmationCard = (
    confirmation: PendingConfirmationView,
  ): HTMLElement => {
    const view = formatConfirmationCard(confirmation);
    const card = document.createElement('article');
    card.className = 'takt-confirm-card';

    const cardHeader = document.createElement('div');
    cardHeader.className = 'takt-confirm-header';
    cardHeader.appendChild(
      createTextElement('span', 'takt-confirm-badge', view.badge),
    );
    cardHeader.appendChild(
      createTextElement('span', 'takt-confirm-title', view.title),
    );
    card.appendChild(cardHeader);

    for (const warningText of view.warnings) {
      card.appendChild(
        createTextElement('div', 'takt-confirm-warning', warningText),
      );
    }

    if (view.details.length > 0) {
      const detailsList = document.createElement('dl');
      detailsList.className = 'takt-confirm-details';
      for (const row of view.details) {
        const rowEl = document.createElement('div');
        rowEl.className = 'takt-confirm-row';
        rowEl.appendChild(createTextElement('dt', 'takt-confirm-dt', row.label));
        rowEl.appendChild(
          createTextElement(
            'dd',
            row.monospace
              ? 'takt-confirm-dd takt-mono'
              : 'takt-confirm-dd',
            row.value,
          ),
        );
        detailsList.appendChild(rowEl);
      }
      card.appendChild(detailsList);
    }

    if (view.codeBlock) {
      const codeWrap = document.createElement('div');
      codeWrap.className = 'takt-confirm-code-wrap';
      codeWrap.appendChild(
        createTextElement('div', 'takt-confirm-dt', view.codeBlock.label),
      );
      const pre = document.createElement('pre');
      pre.className = 'takt-confirm-command';
      const code = document.createElement('code');
      code.textContent = view.codeBlock.text;
      pre.appendChild(code);
      codeWrap.appendChild(pre);
      card.appendChild(codeWrap);
    }

    if (view.diffLines.length > 0) {
      const diffWrap = document.createElement('div');
      diffWrap.className = 'takt-confirm-diff';
      for (const line of view.diffLines) {
        const lineEl = document.createElement('div');
        lineEl.className = `takt-diff-line takt-diff-${line.kind}`;
        lineEl.appendChild(
          createTextElement('span', 'takt-diff-prefix', line.prefix),
        );
        lineEl.appendChild(
          createTextElement('span', 'takt-diff-text', line.text),
        );
        diffWrap.appendChild(lineEl);
      }
      card.appendChild(diffWrap);
    }

    const actions = document.createElement('div');
    actions.className = 'takt-confirm-actions';
    const isSubmitted = submittedConfirmIds.has(view.requestId);

    const denyBtn = createTextElement(
      'button',
      'takt-btn takt-btn-secondary',
      'Deny',
    );
    denyBtn.type = 'button';
    denyBtn.disabled = isSubmitted;

    const approveBtn = createTextElement(
      'button',
      'takt-btn takt-btn-primary',
      'Approve',
    );
    approveBtn.type = 'button';
    approveBtn.disabled = isSubmitted;

    const submitDecision = (approved: boolean): void => {
      if (submittedConfirmIds.has(view.requestId)) {
        return;
      }
      submittedConfirmIds.add(view.requestId);
      approveBtn.disabled = true;
      denyBtn.disabled = true;
      post({
        type: 'confirm_response',
        requestId: view.requestId,
        approved,
      });
    };

    approveBtn.addEventListener('click', () => submitDecision(true));
    denyBtn.addEventListener('click', () => submitDecision(false));

    actions.append(denyBtn, approveBtn);
    card.appendChild(actions);
    return card;
  };

  const updateHeader = (): void => {
    if (!currentState) {
      return;
    }

    const { workspace, model, tokenUsage, mode, preset, availablePresets, activeOperation, hasApiKey } =
      currentState;

    if (workspace.ok) {
      workspaceEl.textContent = workspace.isMultiRoot
        ? `${workspace.workspaceName} (multi-root)`
        : workspace.workspaceName;
      workspaceEl.classList.remove('takt-workspace-blocked');
    } else {
      workspaceEl.textContent = `Workspace unavailable (${workspace.reason})`;
      workspaceEl.classList.add('takt-workspace-blocked');
    }

    modelEl.textContent = model;

    const used = tokenUsage.used.toLocaleString();
    const budget = tokenUsage.budget.toLocaleString();
    budgetLabel.textContent = `${used} / ${budget} (${tokenUsage.percent}%)`;
    const clampedPct = Math.min(100, Math.max(0, tokenUsage.percent));
    budgetFill.style.width = `${clampedPct}%`;
    budgetFill.classList.toggle(
      'over-budget',
      tokenUsage.isOverBudget || tokenUsage.percent >= 100,
    );

    const isIdle = activeOperation === 'idle';
    modeSelect.value = mode;
    modeSelect.disabled = !isIdle;

    clearChildren(presetSelect);
    const seenPresets = new Set<string>();
    for (const option of availablePresets) {
      seenPresets.add(option.name);
      const opt = document.createElement('option');
      opt.value = option.name;
      opt.textContent = `${option.name} (${option.source})`;
      presetSelect.appendChild(opt);
    }
    if (!seenPresets.has(preset)) {
      const fallbackOpt = document.createElement('option');
      fallbackOpt.value = preset;
      fallbackOpt.textContent = preset;
      presetSelect.appendChild(fallbackOpt);
    }
    presetSelect.value = preset;
    presetSelect.disabled = !isIdle;

    compactButton.disabled = !isIdle || !workspace.ok || !hasApiKey;
    clearButton.disabled = false;
  };

  const updateBanners = (): void => {
    clearChildren(bannerStack);
    if (!currentState) {
      return;
    }

    if (!currentState.workspace.ok) {
      bannerStack.appendChild(
        createTextElement(
          'div',
          'takt-banner takt-banner-warning',
          currentState.workspace.message,
        ),
      );
    }

    if (!currentState.hasApiKey) {
      bannerStack.appendChild(
        createTextElement(
          'div',
          'takt-banner takt-banner-warning',
          'Gemini API key not configured. Run "Takt: Set Gemini API Key" from the Command Palette.',
        ),
      );
    }

    if (currentState.lastError) {
      bannerStack.appendChild(
        createTextElement(
          'div',
          'takt-banner takt-banner-error',
          currentState.lastError,
        ),
      );
    }
  };

  const updateStepStatus = (): void => {
    if (!currentState || currentState.activeOperation === 'idle') {
      stepStatusBar.classList.add('hidden');
      stepStatusBar.textContent = '';
      return;
    }
    stepStatusBar.textContent = formatStepText(currentState);
    stepStatusBar.classList.remove('hidden');
  };

  const scrollTimelineToBottom = (): void => {
    timelineContainer.scrollTop = timelineContainer.scrollHeight;
  };

  const updateTimeline = (): void => {
    clearChildren(timelineContainer);
    if (!currentState) {
      return;
    }

    if (currentState.timeline.length === 0) {
      timelineContainer.appendChild(
        createTextElement(
          'div',
          'takt-empty-state',
          'Ask Takt about this workspace, or switch mode/preset above.',
        ),
      );
      return;
    }

    for (const item of currentState.timeline) {
      timelineContainer.appendChild(renderTimelineItem(item));
    }
    scrollTimelineToBottom();
  };

  const updateConfirmations = (): void => {
    clearChildren(confirmationsSection);
    if (!currentState || currentState.pendingConfirmations.length === 0) {
      confirmationsSection.classList.add('hidden');
      return;
    }

    const activeIds = new Set(
      currentState.pendingConfirmations.map((item) => item.requestId),
    );
    for (const trackedId of submittedConfirmIds) {
      if (!activeIds.has(trackedId)) {
        submittedConfirmIds.delete(trackedId);
      }
    }

    confirmationsSection.classList.remove('hidden');
    for (const confirmation of currentState.pendingConfirmations) {
      confirmationsSection.appendChild(renderConfirmationCard(confirmation));
    }
  };

  const updateComposerState = (): void => {
    if (!currentState) {
      sendButton.disabled = true;
      cancelButton.classList.add('hidden');
      promptInput.disabled = true;
      return;
    }

    const { activeOperation, workspace, hasApiKey } = currentState;
    const isIdle = activeOperation === 'idle';
    const isCancellable =
      activeOperation === 'turn' || activeOperation === 'compact';
    const canInteract = workspace.ok && hasApiKey;

    promptInput.disabled = !canInteract;
    const trimmed = promptInput.value.trim();
    const tooLong = promptInput.value.length > MAX_USER_MESSAGE_CHARS;

    sendButton.disabled =
      !isIdle || !canInteract || trimmed.length === 0 || tooLong;

    if (isCancellable || activeOperation === 'cancelling') {
      cancelButton.classList.remove('hidden');
      cancelButton.disabled = activeOperation === 'cancelling';
      cancelButton.textContent =
        activeOperation === 'cancelling' ? 'Cancelling...' : 'Cancel';
    } else {
      cancelButton.classList.add('hidden');
    }

    if (tooLong) {
      composerHint.textContent = `Message exceeds ${MAX_USER_MESSAGE_CHARS.toLocaleString()} characters`;
      composerHint.classList.add('takt-hint-error');
    } else {
      composerHint.textContent = 'Enter to send · Shift+Enter for newline';
      composerHint.classList.remove('takt-hint-error');
    }
  };

  const renderAll = (): void => {
    updateHeader();
    updateBanners();
    updateTimeline();
    updateStepStatus();
    updateConfirmations();
    updateComposerState();
  };

  const handleSend = (): void => {
    if (!currentState || currentState.activeOperation !== 'idle') {
      return;
    }
    if (!currentState.workspace.ok || !currentState.hasApiKey) {
      return;
    }
    const text = promptInput.value.trim();
    if (text.length === 0 || text.length > MAX_USER_MESSAGE_CHARS) {
      return;
    }
    promptInput.value = '';
    updateComposerState();
    post({ type: 'send_message', text });
  };

  // DOM event listeners
  modeSelect.addEventListener('change', () => {
    if (isExecutionMode(modeSelect.value)) {
      post({ type: 'set_mode', mode: modeSelect.value });
    }
  });

  presetSelect.addEventListener('change', () => {
    if (presetSelect.value) {
      post({ type: 'set_preset', preset: presetSelect.value });
    }
  });

  compactButton.addEventListener('click', () => {
    post({ type: 'compact' });
  });

  clearButton.addEventListener('click', () => {
    post({ type: 'clear' });
  });

  cancelButton.addEventListener('click', () => {
    post({ type: 'cancel' });
  });

  sendButton.addEventListener('click', handleSend);

  promptInput.addEventListener('input', updateComposerState);

  promptInput.addEventListener('keydown', (event: KeyboardEvent) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      handleSend();
    }
  });

  // Host message listener
  window.addEventListener('message', (event: MessageEvent<unknown>) => {
    const msg = event.data;
    if (!isHostMessage(msg)) {
      return;
    }

    if (msg.type === 'state_snapshot') {
      submittedConfirmIds.clear();
      currentState = msg.state;
      renderAll();
      return;
    }

    if (!currentState) {
      post({ type: 'ready' });
      return;
    }

    if (msg.sessionEpoch < currentState.sessionEpoch) {
      return;
    }
    if (msg.sessionEpoch > currentState.sessionEpoch) {
      post({ type: 'ready' });
      return;
    }

    switch (msg.type) {
      case 'timeline_append': {
        const alreadyExists = currentState.timeline.some(
          (entry) => entry.id === msg.item.id,
        );
        if (alreadyExists) {
          return;
        }
        const wasEmpty = currentState.timeline.length === 0;
        currentState = {
          ...currentState,
          timeline: [...currentState.timeline, msg.item],
        };
        if (wasEmpty) {
          clearChildren(timelineContainer);
        }
        timelineContainer.appendChild(renderTimelineItem(msg.item));
        scrollTimelineToBottom();
        return;
      }

      case 'status_update':
        currentState = {
          ...currentState,
          activeOperation: msg.activeOperation,
          tokenUsage: msg.tokenUsage,
          stepStatus: msg.stepStatus,
        };
        updateHeader();
        updateStepStatus();
        updateComposerState();
        return;

      case 'confirm_request': {
        const exists = currentState.pendingConfirmations.some(
          (item) => item.requestId === msg.confirmation.requestId,
        );
        if (!exists) {
          currentState = {
            ...currentState,
            pendingConfirmations: [
              ...currentState.pendingConfirmations,
              msg.confirmation,
            ],
          };
          updateConfirmations();
        }
        return;
      }

      case 'confirm_resolved':
        submittedConfirmIds.delete(msg.requestId);
        currentState = {
          ...currentState,
          pendingConfirmations: currentState.pendingConfirmations.filter(
            (item) => item.requestId !== msg.requestId,
          ),
        };
        updateConfirmations();
        return;

      case 'error':
        currentState = {
          ...currentState,
          lastError: msg.message,
        };
        updateBanners();
        return;
    }
  });

  // Handshake with Extension Host
  post({ type: 'ready' });
}

main();
