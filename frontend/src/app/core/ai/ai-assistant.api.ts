import { HttpClient } from '@angular/common/http';
import { Injectable, effect, inject, signal } from '@angular/core';
import { Observable, firstValueFrom } from 'rxjs';
import { AuthService } from '../auth/auth.service';
import { errorMessage } from '../http/error-message';

export interface AiChatTurn {
  role: 'user' | 'model';
  content: string;
}

export interface AiChatRequest {
  message: string;
  history?: AiChatTurn[];
}

export interface AiToolBadge {
  toolName: string;
  domainEn: string;
  domainAr: string;
  scopeNote?: string | null;
}

export interface AiChatResponse {
  reply: string;
  toolsUsed: AiToolBadge[];
  model: string;
  configured: boolean;
  errorCode?: string | null;
}

export interface AiSuggestedPrompt {
  titleEn: string;
  titleAr: string;
  prompt: string;
  domainEn: string;
  domainAr: string;
}

export interface AiBranchScopeInfo {
  isMultiBranch: boolean;
  isLockedToBranch: boolean;
  activeBranchId: string | null;
  activeBranchName: string | null;
  activeBranchNameAr: string | null;
}

export interface AiStatusResponse {
  enabled: boolean;
  configured: boolean;
  model: string;
  today: string;
  currencySymbol: string;
  allowedTools: string[];
  suggestedPrompts: AiSuggestedPrompt[];
  branchScope: AiBranchScopeInfo;
}

export interface ChatMessage {
  id: number;
  role: 'user' | 'model';
  content: string;
  toolsUsed?: AiToolBadge[];
  errorCode?: string | null;
  timestamp: Date;
}

@Injectable({ providedIn: 'root' })
export class AiAssistantApi {
  private readonly http = inject(HttpClient);

  status(): Observable<AiStatusResponse> {
    return this.http.get<AiStatusResponse>('/api/ai/status');
  }

  chat(request: AiChatRequest): Observable<AiChatResponse> {
    return this.http.post<AiChatResponse>('/api/ai/chat', request);
  }
}

// Holds session conversation history across route navigations and clears automatically on sign-out.
@Injectable({ providedIn: 'root' })
export class AiChatStore {
  private readonly api = inject(AiAssistantApi);
  private readonly auth = inject(AuthService);
  private nextId = 1;

  readonly open = signal(false);
  readonly status = signal<AiStatusResponse | null>(null);
  readonly statusLoading = signal(false);
  readonly messages = signal<ChatMessage[]>([]);
  readonly sending = signal(false);
  readonly error = signal<string | null>(null);

  constructor() {
    effect(() => {
      if (!this.auth.me()) {
        this.open.set(false);
        this.status.set(null);
        this.messages.set([]);
        this.error.set(null);
      }
    });
  }

  openDrawer(): void {
    this.open.set(true);
    void this.refreshStatus();
  }

  closeDrawer(): void {
    this.open.set(false);
  }

  toggleDrawer(): void {
    if (this.open()) {
      this.closeDrawer();
    } else {
      this.openDrawer();
    }
  }

  resetChat(): void {
    this.messages.set([]);
    this.error.set(null);
  }

  async refreshStatus(): Promise<void> {
    this.statusLoading.set(true);
    try {
      const s = await firstValueFrom(this.api.status());
      this.status.set(s);
    } catch {
      // Keep previous status if offline; send() will surface any error cleanly.
    } finally {
      this.statusLoading.set(false);
    }
  }

  async send(rawText: string): Promise<void> {
    const text = rawText.trim();
    if (!text || this.sending()) return;

    this.error.set(null);
    const history: AiChatTurn[] = this.messages()
      .filter((m) => !m.errorCode)
      .slice(-12)
      .map((m) => ({ role: m.role, content: m.content }));

    const userMsg: ChatMessage = {
      id: this.nextId++,
      role: 'user',
      content: text,
      timestamp: new Date(),
    };
    this.messages.update((list) => [...list, userMsg]);
    this.sending.set(true);

    try {
      const res = await firstValueFrom(this.api.chat({ message: text, history }));
      if (!res.configured && this.status()) {
        this.status.update((s) => (s ? { ...s, configured: false } : s));
      }
      const replyMsg: ChatMessage = {
        id: this.nextId++,
        role: 'model',
        content: res.reply,
        toolsUsed: res.toolsUsed ?? [],
        errorCode: res.errorCode ?? null,
        timestamp: new Date(),
      };
      this.messages.update((list) => [...list, replyMsg]);
    } catch (err) {
      const friendly = errorMessage(
        err,
        'Could not reach the AI Assistant right now. Please try again. · تعذر الاتصال بالمساعد الذكي حالياً، يرجى المحاولة مرة أخرى.',
      );
      this.messages.update((list) => [
        ...list,
        {
          id: this.nextId++,
          role: 'model',
          content: friendly,
          errorCode: 'REQUEST_FAILED',
          timestamp: new Date(),
        },
      ]);
    } finally {
      this.sending.set(false);
    }
  }
}
