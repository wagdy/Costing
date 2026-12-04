import { A11yModule } from '@angular/cdk/a11y';
import { Component, ElementRef, computed, effect, inject, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatTooltipModule } from '@angular/material/tooltip';
import { AiChatStore, AiSuggestedPrompt, ChatMessage } from '../../core/ai/ai-assistant.api';
import { MarkdownBlock, parseMarkdownBlocks } from './ai-markdown';

interface RenderedMessage {
  raw: ChatMessage;
  blocks: MarkdownBlock[];
}

// Sleek, RTL/LTR-aware slide-over Gemini AI Assistant drawer (المساعد الذكي).
// Uses a pure DOM-safe Markdown renderer (zero innerHTML) and includes one-click copy per reply.
@Component({
  selector: 'app-ai-assistant-drawer',
  imports: [A11yModule, FormsModule, MatButtonModule, MatIconModule, MatTooltipModule],
  template: `
    @if (store.open()) {
      <div class="backdrop no-print" (click)="store.closeDrawer()" aria-hidden="true"></div>
      <aside
        class="drawer no-print"
        role="dialog"
        aria-modal="true"
        aria-labelledby="ai-drawer-title"
        [cdkTrapFocus]="true"
        (keydown.escape)="store.closeDrawer()"
      >
        <header class="drawer-head">
          <div class="head-left">
            <span class="ai-mark" aria-hidden="true"><mat-icon>auto_awesome</mat-icon></span>
            <div class="head-copy">
              <h2 id="ai-drawer-title">
                AI Assistant <span class="title-ar" lang="ar">المساعد الذكي</span>
              </h2>
              @if (branchBadge(); as b) {
                <span class="scope-line">
                  <mat-icon aria-hidden="true">storefront</mat-icon>
                  {{ b }}
                </span>
              }
            </div>
          </div>

          <div class="head-actions">
            @if (store.messages().length > 0) {
              <button
                mat-stroked-button
                type="button"
                class="new-chat-btn"
                (click)="newChat()"
                [disabled]="store.sending()"
                matTooltip="Start a fresh conversation · محادثة جديدة"
              >
                <mat-icon>add_comment</mat-icon>
                <span>New Chat</span>
              </button>
            }
            <button mat-icon-button type="button" (click)="store.closeDrawer()" aria-label="Close AI Assistant">
              <mat-icon>close</mat-icon>
            </button>
          </div>
        </header>

        @if (store.status(); as st) {
          @if (!st.configured) {
            <div class="setup-banner" role="status">
              <mat-icon>vpn_key</mat-icon>
              <div>
                <strong>Gemini API key not configured yet · مفتاح Gemini غير مفعّل بعد</strong>
                <p>
                  Set <code>Gemini__ApiKey</code> on the backend server (or User Secrets) to enable live AI analysis.
                  <span class="ar" lang="ar">أضف متغير البيئة <code>Gemini__ApiKey</code> على الخادم لتفعيل المساعد الذكي.</span>
                </p>
              </div>
            </div>
          }
        }

        <div #feed class="chat-feed" aria-live="polite">
          @if (renderedMessages().length === 0) {
            <section class="welcome">
              <div class="welcome-hero">
                <span class="hero-icon"><mat-icon>auto_awesome</mat-icon></span>
                <h3>Ask anything about your restaurant</h3>
                <p class="welcome-ar" lang="ar" dir="rtl">اسألني عن المبيعات، تكلفة الطعام، هندسة المنيو، المخزون، الهالك، أو الماليات</p>
                <small>Grounded in live database numbers · مدعوم ببيانات النظام المباشرة</small>
              </div>

              @if (starterPrompts().length > 0) {
                <div class="starters">
                  <span class="starters-lbl">Suggested questions · أسئلة مقترحة</span>
                  @for (chip of starterPrompts(); track chip.prompt) {
                    <button
                      type="button"
                      class="starter-chip"
                      [disabled]="store.sending()"
                      (click)="askPrompt(chip)"
                    >
                      <span class="chip-domain">{{ chip.domainEn }} · <span lang="ar">{{ chip.domainAr }}</span></span>
                      <span class="chip-ar" lang="ar" dir="rtl">{{ chip.titleAr }}</span>
                      <span class="chip-en">{{ chip.titleEn }}</span>
                    </button>
                  }
                </div>
              }
            </section>
          } @else {
            @for (m of renderedMessages(); track m.raw.id) {
              <article class="msg" [class.user]="m.raw.role === 'user'" [class.assistant]="m.raw.role === 'model'" [class.err]="!!m.raw.errorCode">
                <div class="bubble" dir="auto">
                  @if (m.raw.role === 'user') {
                    <p class="user-text">{{ m.raw.content }}</p>
                  } @else {
                    <div class="md-body">
                      @for (block of m.blocks; track $index) {
                        @switch (block.kind) {
                          @case ('heading') {
                            <h4 class="md-h" [class.h3]="block.level === 3">
                              @for (r of block.runs; track $index) {
                                @if (r.kind === 'bold') { <strong>{{ r.value }}</strong> }
                                @else if (r.kind === 'code') { <code>{{ r.value }}</code> }
                                @else { {{ r.value }} }
                              }
                            </h4>
                          }
                          @case ('paragraph') {
                            <p>
                              @for (r of block.runs; track $index) {
                                @if (r.kind === 'bold') { <strong>{{ r.value }}</strong> }
                                @else if (r.kind === 'code') { <code>{{ r.value }}</code> }
                                @else { {{ r.value }} }
                              }
                            </p>
                          }
                          @case ('ul') {
                            <ul>
                              @for (item of block.items; track $index) {
                                <li>
                                  @for (r of item; track $index) {
                                    @if (r.kind === 'bold') { <strong>{{ r.value }}</strong> }
                                    @else if (r.kind === 'code') { <code>{{ r.value }}</code> }
                                    @else { {{ r.value }} }
                                  }
                                </li>
                              }
                            </ul>
                          }
                          @case ('ol') {
                            <ol>
                              @for (item of block.items; track $index) {
                                <li>
                                  @for (r of item; track $index) {
                                    @if (r.kind === 'bold') { <strong>{{ r.value }}</strong> }
                                    @else if (r.kind === 'code') { <code>{{ r.value }}</code> }
                                    @else { {{ r.value }} }
                                  }
                                </li>
                              }
                            </ol>
                          }
                          @case ('table') {
                            <div class="md-table-wrap">
                              <table>
                                <thead>
                                  <tr>
                                    @for (h of block.headers; track $index) {
                                      <th>
                                        @for (r of h; track $index) {
                                          @if (r.kind === 'bold') { <strong>{{ r.value }}</strong> }
                                          @else if (r.kind === 'code') { <code>{{ r.value }}</code> }
                                          @else { {{ r.value }} }
                                        }
                                      </th>
                                    }
                                  </tr>
                                </thead>
                                <tbody>
                                  @for (row of block.rows; track $index) {
                                    <tr>
                                      @for (cell of row; track $index) {
                                        <td>
                                          @for (r of cell; track $index) {
                                            @if (r.kind === 'bold') { <strong>{{ r.value }}</strong> }
                                            @else if (r.kind === 'code') { <code>{{ r.value }}</code> }
                                            @else { {{ r.value }} }
                                          }
                                        </td>
                                      }
                                    </tr>
                                  }
                                </tbody>
                              </table>
                            </div>
                          }
                        }
                      }
                    </div>

                    <footer class="bubble-foot">
                      <div class="tools-strip">
                        @if (m.raw.toolsUsed?.length) {
                          <span class="tools-lbl">Checked:</span>
                          @for (t of m.raw.toolsUsed!; track t.toolName + (t.scopeNote ?? '')) {
                            <span class="tool-badge" [matTooltip]="t.scopeNote ?? ''">
                              {{ t.domainEn }} · <span lang="ar">{{ t.domainAr }}</span>
                              @if (t.scopeNote) { <small>({{ t.scopeNote }})</small> }
                            </span>
                          }
                        }
                      </div>
                      <button
                        type="button"
                        class="copy-btn"
                        [class.copied]="copiedId() === m.raw.id"
                        (click)="copyReply(m.raw)"
                        [attr.aria-label]="copiedId() === m.raw.id ? 'Copied reply' : 'Copy reply'"
                        matTooltip="Copy response · نسخ الرد"
                      >
                        <mat-icon>{{ copiedId() === m.raw.id ? 'check' : 'content_copy' }}</mat-icon>
                        <span>{{ copiedId() === m.raw.id ? 'Copied · تم النسخ' : 'Copy' }}</span>
                      </button>
                    </footer>
                  }
                </div>
              </article>
            }
          }

          @if (store.sending()) {
            <article class="msg assistant typing-msg" aria-label="AI Assistant is analyzing">
              <div class="bubble typing">
                <span class="dots"><i></i><i></i><i></i></span>
                <span class="typing-txt">Analyzing live data… · جاري تحليل بيانات النظام…</span>
              </div>
            </article>
          }
        </div>

        <footer class="composer">
          <div class="composer-box">
            <textarea
              #inputBox
              [(ngModel)]="draft"
              (keydown)="onKeydown($event)"
              rows="2"
              maxlength="2000"
              dir="auto"
              [disabled]="store.sending()"
              placeholder="Ask in Arabic or English… اسأل عن المبيعات، التكلفة، المخزون..."
              aria-label="Ask the AI Assistant"
            ></textarea>
            <button
              mat-flat-button
              type="button"
              class="send-btn"
              [disabled]="store.sending() || !draft().trim()"
              (click)="submit()"
              aria-label="Send message"
            >
              <mat-icon>send</mat-icon>
            </button>
          </div>
          <small class="composer-hint">Read-only assistant · respects your branch &amp; section permissions · Enter to send</small>
        </footer>
      </aside>
    }
  `,
  styles: `
    .backdrop {
      position: fixed;
      inset: 0;
      z-index: 55;
      background: rgb(15 23 42 / 42%);
      animation: ai-fade 160ms ease;
    }
    .drawer {
      position: fixed;
      top: 0;
      bottom: 0;
      inset-inline-end: 0;
      z-index: 56;
      display: flex;
      flex-direction: column;
      width: min(540px, 96vw);
      background: #f8fafc;
      box-shadow: -14px 0 40px -10px rgb(15 23 42 / 30%);
      animation: ai-slide 200ms cubic-bezier(0.2, 0.8, 0.2, 1);
    }
    .drawer-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 14px 16px;
      background: #fff;
      border-bottom: 1px solid #e2e8f0;
    }
    .head-left { display: flex; align-items: center; gap: 10px; min-width: 0; }
    .ai-mark {
      display: grid;
      place-items: center;
      width: 38px;
      height: 38px;
      border-radius: 12px;
      background: linear-gradient(135deg, #4f46e5, #7c3aed);
      color: #fff;
      box-shadow: 0 4px 12px rgb(79 70 229 / 28%);
      flex: none;
      mat-icon { width: 20px; height: 20px; font-size: 20px; }
    }
    .head-copy {
      min-width: 0;
      h2 { margin: 0; font-size: 16px; font-weight: 750; color: #0f172a; display: flex; flex-wrap: wrap; align-items: baseline; gap: 6px; }
      .title-ar { font-size: 13px; font-weight: 600; color: #64748b; direction: rtl; unicode-bidi: isolate; }
    }
    .scope-line {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      font-size: 11.5px;
      color: #475569;
      mat-icon { width: 13px; height: 13px; font-size: 13px; color: #4f46e5; }
    }
    .head-actions { display: flex; align-items: center; gap: 6px; flex: none; }
    .new-chat-btn { height: 34px; padding-inline: 10px; font-size: 12.5px; }

    .setup-banner {
      display: flex;
      gap: 10px;
      padding: 12px 16px;
      background: #fffbeb;
      border-bottom: 1px solid #fde68a;
      color: #92400e;
      font-size: 12.5px;
      mat-icon { color: #d97706; flex: none; margin-top: 2px; }
      p { margin: 4px 0 0; line-height: 1.45; }
      code { padding: 1px 5px; border-radius: 5px; background: rgb(146 64 14 / 10%); font-size: 11.5px; }
      .ar { display: block; margin-top: 3px; direction: rtl; text-align: start; }
    }

    .chat-feed {
      flex: 1;
      overflow-y: auto;
      padding: 16px;
      display: flex;
      flex-direction: column;
      gap: 12px;
      overscroll-behavior: contain;
    }
    .welcome { display: grid; gap: 18px; margin-block: auto; padding-block: 8px; }
    .welcome-hero {
      text-align: center;
      padding: 18px 14px;
      border-radius: 16px;
      background: linear-gradient(135deg, #eef2ff, #fff 78%);
      border: 1px solid #c7d2fe;
      .hero-icon {
        display: inline-grid;
        place-items: center;
        width: 44px;
        height: 44px;
        border-radius: 14px;
        background: linear-gradient(135deg, #4f46e5, #7c3aed);
        color: #fff;
        margin-bottom: 8px;
      }
      h3 { margin: 0 0 4px; font-size: 16px; font-weight: 700; color: #0f172a; }
      .welcome-ar { margin: 0 0 6px; font-size: 13.5px; color: #334155; }
      small { font-size: 11.5px; color: #64748b; }
    }
    .starters { display: grid; gap: 8px; }
    .starters-lbl { font-size: 11.5px; font-weight: 700; color: #64748b; text-transform: uppercase; letter-spacing: 0.04em; }
    .starter-chip {
      display: grid;
      gap: 2px;
      padding: 10px 13px;
      border-radius: 12px;
      border: 1px solid #e2e8f0;
      background: #fff;
      text-align: start;
      cursor: pointer;
      transition: border-color 140ms, background-color 140ms, box-shadow 140ms;
      &:hover:not(:disabled) { border-color: #6366f1; background: #eef2ff; box-shadow: 0 2px 8px -3px rgb(79 70 229 / 22%); }
      .chip-domain { font-size: 10.5px; font-weight: 700; color: #4f46e5; text-transform: uppercase; letter-spacing: 0.03em; }
      .chip-ar { font-size: 13.5px; font-weight: 650; color: #0f172a; }
      .chip-en { font-size: 12px; color: #64748b; }
    }

    .msg { display: flex; }
    .msg.user { justify-content: flex-end; }
    .msg.assistant { justify-content: flex-start; }
    .bubble {
      max-width: 92%;
      padding: 11px 14px;
      border-radius: 15px;
      font-size: 13.5px;
      line-height: 1.55;
      word-break: break-word;
    }
    .msg.user .bubble {
      background: linear-gradient(135deg, #4f46e5, #4338ca);
      color: #fff;
      border-end-end-radius: 5px;
      box-shadow: 0 3px 10px rgb(79 70 229 / 22%);
      .user-text { margin: 0; white-space: pre-wrap; }
    }
    .msg.assistant .bubble {
      width: 100%;
      background: #fff;
      color: #0f172a;
      border: 1px solid #e2e8f0;
      border-end-start-radius: 5px;
      box-shadow: 0 1px 4px rgb(15 23 42 / 5%);
    }
    .msg.assistant.err .bubble { border-color: #fca5a5; background: #fef2f2; color: #7f1d1d; }

    .md-body {
      p { margin: 0 0 8px; &:last-child { margin-bottom: 0; } }
      .md-h { margin: 10px 0 6px; font-size: 14px; font-weight: 750; color: #0f172a; &:first-child { margin-top: 0; } &.h3 { font-size: 13.5px; } }
      ul, ol { margin: 4px 0 8px; padding-inline-start: 20px; li { margin-bottom: 4px; } }
      code { padding: 1px 5px; border-radius: 5px; background: #f1f5f9; color: #312e81; font-size: 12px; }
    }
    .md-table-wrap {
      overflow-x: auto;
      margin: 8px 0;
      border-radius: 10px;
      border: 1px solid #e2e8f0;
      table { width: 100%; border-collapse: collapse; font-size: 12px; font-variant-numeric: tabular-nums; }
      th, td { padding: 6px 9px; border-bottom: 1px solid #e2e8f0; text-align: start; white-space: nowrap; }
      th { background: #f8fafc; font-weight: 700; color: #334155; }
      tr:last-child td { border-bottom: 0; }
    }

    .bubble-foot {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 6px 8px;
      margin-top: 10px;
      padding-top: 8px;
      border-top: 1px solid #f1f5f9;
    }
    .tools-strip { display: flex; flex-wrap: wrap; align-items: center; gap: 5px; min-width: 0; }
    .tools-lbl { font-size: 11px; font-weight: 650; color: #64748b; }
    .tool-badge {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 2px 8px;
      border-radius: 999px;
      background: #eef2ff;
      color: #4338ca;
      font-size: 11px;
      font-weight: 650;
      small { opacity: 0.78; font-weight: 500; }
    }
    .copy-btn {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 3px 9px;
      border-radius: 8px;
      border: 1px solid #e2e8f0;
      background: #f8fafc;
      color: #475569;
      font-size: 11.5px;
      font-weight: 600;
      cursor: pointer;
      transition: background-color 130ms, color 130ms, border-color 130ms;
      mat-icon { width: 14px; height: 14px; font-size: 14px; }
      &:hover { background: #eef2ff; border-color: #c7d2fe; color: #4338ca; }
      &.copied { background: #e6f4ea; border-color: #86efac; color: #1e6b34; }
    }

    .bubble.typing { display: inline-flex; align-items: center; gap: 10px; width: auto; padding: 10px 14px; }
    .typing-txt { font-size: 12.5px; color: #475569; }
    .dots {
      display: inline-flex;
      gap: 4px;
      i {
        width: 7px;
        height: 7px;
        border-radius: 50%;
        background: #4f46e5;
        animation: ai-bounce 1.2s infinite ease-in-out;
        &:nth-child(2) { animation-delay: 0.2s; }
        &:nth-child(3) { animation-delay: 0.4s; }
      }
    }

    .composer {
      padding: 12px 14px 10px;
      background: #fff;
      border-top: 1px solid #e2e8f0;
    }
    .composer-box {
      display: flex;
      align-items: flex-end;
      gap: 8px;
      padding: 6px 8px 6px 12px;
      border-radius: 14px;
      border: 1px solid #cbd5e1;
      background: #f8fafc;
      &:focus-within { border-color: #6366f1; background: #fff; box-shadow: 0 0 0 3px rgb(99 102 241 / 14%); }
      textarea {
        flex: 1;
        resize: none;
        border: 0;
        background: transparent;
        font: inherit;
        font-size: 13.5px;
        line-height: 1.45;
        color: #0f172a;
        max-height: 120px;
        &:focus { outline: none; }
      }
      .send-btn {
        min-width: 40px;
        width: 40px;
        height: 40px;
        padding: 0;
        border-radius: 10px;
        background: linear-gradient(135deg, #4f46e5, #4338ca);
        color: #fff;
        mat-icon { margin: 0; }
      }
    }
    .composer-hint { display: block; margin-top: 6px; font-size: 11px; color: #64748b; text-align: center; }

    @keyframes ai-fade { from { opacity: 0; } }
    @keyframes ai-slide { from { transform: translateX(28px); opacity: 0.6; } }
    @keyframes ai-bounce { 0%, 80%, 100% { transform: scale(0.6); opacity: 0.4; } 40% { transform: scale(1); opacity: 1; } }
  `,
})
export class AiAssistantDrawer {
  protected readonly store = inject(AiChatStore);
  private readonly feedEl = viewChild<ElementRef<HTMLElement>>('feed');
  private readonly inputEl = viewChild<ElementRef<HTMLTextAreaElement>>('inputBox');

  protected readonly draft = signal('');
  protected readonly copiedId = signal<number | null>(null);
  private copyTimer: ReturnType<typeof setTimeout> | null = null;

  protected readonly renderedMessages = computed<RenderedMessage[]>(() =>
    this.store.messages().map((raw) => ({
      raw,
      blocks: raw.role === 'model' ? parseMarkdownBlocks(raw.content) : [],
    })),
  );

  protected readonly starterPrompts = computed<AiSuggestedPrompt[]>(() => {
    const serverPrompts = this.store.status()?.suggestedPrompts;
    if (serverPrompts && serverPrompts.length > 0) return serverPrompts;
    return [
      {
        titleEn: "Today's live POS sales & cash vs. card",
        titleAr: 'مبيعات الكاشير اللحظية النهاردة وتفاصيل الكاش والفيزا',
        prompt: 'مبيعات الكاشير اللحظية النهاردة وتفاصيل الكاش والفيزا',
        domainEn: 'Live POS',
        domainAr: 'مبيعات الكاشير',
      },
      {
        titleEn: 'Supplier price comparison & recent hikes',
        titleAr: 'قارن أسعار الموردين وإيه الخامات اللي سعرها زاد مؤخراً',
        prompt: 'قارن أسعار الموردين وإيه الخامات اللي سعرها زاد مؤخراً',
        domainEn: 'Supplier Prices',
        domainAr: 'أسعار الموردين',
      },
      {
        titleEn: 'Last 7 days sales & profit',
        titleAr: 'ملخص مبيعات وأرباح آخر ٧ أيام',
        prompt: 'اعرض لي ملخص مبيعات وأرباح آخر 7 أيام ونسبة تكلفة الطعام ومقارنتها بالفترة السابقة',
        domainEn: 'Sales',
        domainAr: 'المبيعات',
      },
      {
        titleEn: 'High cost & missing recipes',
        titleAr: 'الأصناف الأعلى تكلفة أو بدون وصفة',
        prompt: 'ما هي الأصناف الأعلى في نسبة التكلفة والأصناف المباعة بدون وصفة خلال آخر 30 يوم؟',
        domainEn: 'Menu Engineering',
        domainAr: 'هندسة المنيو',
      },
      {
        titleEn: 'Top wasted items this month',
        titleAr: 'أكثر خامات فيها هالك هذا الشهر',
        prompt: 'ما هي أكثر الخامات اللي فيها هالك أو كسر هذا الشهر وتكلفتها كام؟',
        domainEn: 'Waste',
        domainAr: 'الهالك',
      },
      {
        titleEn: 'Low-stock materials to reorder',
        titleAr: 'الخامات اللي قربت تخلص',
        prompt: 'ما هي الخامات اللي قربت تخلص أو وصلت لحد إعادة الطلب حالياً؟',
        domainEn: 'Stock',
        domainAr: 'المخزون',
      },
    ];
  });

  protected readonly branchBadge = computed<string | null>(() => {
    const scope = this.store.status()?.branchScope;
    if (!scope) return null;
    if (scope.isLockedToBranch) {
      return `Branch: ${scope.activeBranchName ?? 'Assigned'} · فرع محدد`;
    }
    if (scope.isMultiBranch) {
      return `Active branch: ${scope.activeBranchName ?? 'All branches'} · كل الفروع متاحة`;
    }
    return scope.activeBranchName ?? null;
  });

  constructor() {
    effect(() => {
      // Auto-scroll to newest message or typing indicator.
      this.store.messages();
      this.store.sending();
      const open = this.store.open();
      if (!open) return;
      queueMicrotask(() => {
        const el = this.feedEl()?.nativeElement;
        if (el) el.scrollTop = el.scrollHeight;
      });
    });

    effect(() => {
      if (this.store.open()) {
        queueMicrotask(() => this.inputEl()?.nativeElement.focus());
      }
    });
  }

  protected askPrompt(chip: AiSuggestedPrompt): void {
    void this.store.send(chip.prompt);
  }

  protected submit(): void {
    const text = this.draft().trim();
    if (!text || this.store.sending()) return;
    this.draft.set('');
    void this.store.send(text);
  }

  protected onKeydown(event: KeyboardEvent): void {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      this.submit();
    }
  }

  protected newChat(): void {
    this.store.resetChat();
    this.draft.set('');
    queueMicrotask(() => this.inputEl()?.nativeElement.focus());
  }

  protected async copyReply(message: ChatMessage): Promise<void> {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(message.content);
      }
      this.copiedId.set(message.id);
      if (this.copyTimer) clearTimeout(this.copyTimer);
      this.copyTimer = setTimeout(() => this.copiedId.set(null), 1800);
    } catch {
      // Ignore clipboard denial in restricted environments.
    }
  }
}
