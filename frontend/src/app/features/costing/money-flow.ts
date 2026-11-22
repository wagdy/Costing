import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { LiveFlow } from '../../core/costing/live-sales';
import { Company } from '../../core/settings/company';

// The day's money as a flow (فلو شارت تدفق المبيعات والمصروفات): gross sales (before voids) splitting
// into voids, discounts and net sales; net sales, the service charge and VAT making what was
// collected; what was collected splitting into the ways it was paid; the cash losing the day's cash
// expenses and landing on the net cash left. Every ribbon as wide as its money; a node tapped or
// hovered lights its ribbons and says its amount and share.

interface FlowNode {
  key: string;
  en: string;
  ar: string;
  value: number;
  column: number;
  color: string;
  // The share is of this node's amount.
  of: string;
}

interface FlowLink {
  from: string;
  to: string;
  value: number;
}

interface PlacedNode extends FlowNode {
  x: number;
  y: number;
  h: number;
}

interface PlacedLink extends FlowLink {
  path: string;
  width: number;
  color: string;
}

// The bars span Width; every label sits to the right of its bar, the last column's in the margin.
const Width = 1000;
const LabelRoom = 220;
const Height = 540;
const NodeWidth = 14;
const Gap = 46;
const Columns = 5;

// The reference palette's categorical slots (the same as the spending pies), and a neutral for the totals.
const Colors = {
  total: '#475569',
  net: '#4f46e5',
  loss: '#c23b6e',
  discount: '#d9a404',
  service: '#8e5bc4',
  vat: '#5c9e31',
  cash: '#2a78d6',
  card: '#eb6834',
  wallet: '#8e5bc4',
  apps: '#1b998b',
  credit: '#d9a404',
  remain: '#5c9e31',
};

@Component({
  selector: 'app-money-flow',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="frame">
      <svg [attr.viewBox]="'0 0 ' + (width + labelRoom) + ' ' + placed().height" role="img" [attr.aria-label]="describe()" preserveAspectRatio="xMidYMid meet">
        @for (l of placed().links; track l.from + l.to) {
          <path class="link" [attr.d]="l.path" [attr.stroke]="l.color" [attr.stroke-width]="l.width"
            [class.dim]="active() && active() !== l.from && active() !== l.to" [class.lit]="active() === l.from || active() === l.to">
            <title>{{ name(l.from) }} → {{ name(l.to) }}: {{ money(l.value) }}</title>
          </path>
        }
        @for (n of placed().nodes; track n.key) {
          <g class="node" tabindex="0" role="button" [attr.aria-label]="n.en + ': ' + money(n.value)" (mouseenter)="active.set(n.key)" (mouseleave)="active.set(null)"
            (focus)="active.set(n.key)" (blur)="active.set(null)" (click)="active.set(active() === n.key ? null : n.key)"
            [class.dim]="active() && active() !== n.key && !linked(n.key)">
            <rect [attr.x]="n.x" [attr.y]="n.y" [attr.width]="nodeWidth" [attr.height]="n.h" [attr.fill]="n.color" rx="4" />
            <!-- Three short lines beside the bar: English, Arabic, the amount and its share. -->
            <text [attr.x]="labelX(n)" [attr.y]="n.y + n.h / 2 - 20" class="label">{{ n.en }}</text>
            <text [attr.x]="labelX(n)" [attr.y]="n.y + n.h / 2 + 2" class="label ar">{{ n.ar }}</text>
            <text [attr.x]="labelX(n)" [attr.y]="n.y + n.h / 2 + 24" class="amount">
              {{ money(n.value) }}@if (share(n); as s) { <tspan class="pct"> · {{ s }}</tspan> }
            </text>
          </g>
        }
      </svg>
    </div>
    @if (activeNode(); as n) {
      <p class="detail" aria-live="polite"><strong>{{ n.en }} · {{ n.ar }}</strong> {{ money(n.value) }}@if (share(n); as s) { — {{ s }} }</p>
    } @else {
      <p class="detail muted">Tap or hover any step for its amount and share. · اضغط على أي خطوة لترى قيمتها.</p>
    }
  `,
  styles: `
    :host { display: block; }
    .frame { overflow-x: auto; }
    svg { display: block; width: 100%; min-width: 600px; height: auto; }
    .link { fill: none; stroke-opacity: 0.28; transition: stroke-opacity 120ms ease; }
    .link.lit { stroke-opacity: 0.6; }
    .link.dim { stroke-opacity: 0.08; }
    .node { cursor: pointer; outline: none; transition: opacity 120ms ease; }
    .node.dim { opacity: 0.35; }
    .label { font-size: 20px; font-weight: 600; fill: var(--app-slate-900, #0f172a); }
    .label.ar { font-size: 18px; font-weight: 500; fill: var(--app-slate-600, #475569); unicode-bidi: plaintext; }
    .amount { font-size: 19px; fill: var(--app-slate-600, #475569); font-variant-numeric: tabular-nums; }
    .pct { fill: var(--app-slate-500, #64748b); }
    .detail { margin: 6px 0 0; font-size: 14px; }
    .muted { color: var(--app-slate-500, #64748b); }
  `,
})
export class MoneyFlow {
  private readonly company = inject(Company);
  readonly flow = input.required<LiveFlow>();

  protected readonly width = Width;
  protected readonly labelRoom = LabelRoom;
  protected readonly nodeWidth = NodeWidth;
  protected readonly active = signal<string | null>(null);

  private readonly graph = computed(() => {
    const f = this.flow();
    const expenses = Math.min(f.cashExpenses, Math.max(f.cash, 0));
    const nodes: FlowNode[] = [
      { key: 'gross', en: 'Gross sales', ar: 'إجمالي المبيعات', value: f.gross, column: 0, color: Colors.total, of: 'gross' },
      { key: 'voids', en: 'Voids', ar: 'الإلغاءات', value: f.voids, column: 1, color: Colors.loss, of: 'gross' },
      { key: 'discounts', en: 'Discounts', ar: 'الخصومات', value: f.discounts, column: 1, color: Colors.discount, of: 'gross' },
      { key: 'net', en: 'Net sales', ar: 'صافي المبيعات', value: f.netSales, column: 1, color: Colors.net, of: 'gross' },
      { key: 'service', en: 'Service', ar: 'الخدمة', value: f.service, column: 1, color: Colors.service, of: 'collected' },
      { key: 'vat', en: 'VAT', ar: 'الضريبة', value: f.vat, column: 1, color: Colors.vat, of: 'collected' },
      { key: 'collected', en: 'Total collected', ar: 'إجمالي التحصيل', value: f.collected, column: 2, color: Colors.total, of: 'collected' },
      { key: 'cash', en: 'Cash', ar: 'كاش', value: f.cash, column: 3, color: Colors.cash, of: 'collected' },
      { key: 'card', en: 'Visa / card', ar: 'فيزا', value: f.card, column: 3, color: Colors.card, of: 'collected' },
      { key: 'wallet', en: 'Wallet', ar: 'محفظة', value: f.wallet, column: 3, color: Colors.wallet, of: 'collected' },
      { key: 'apps', en: 'Delivery apps', ar: 'تطبيقات التوصيل', value: f.aggregators, column: 3, color: Colors.apps, of: 'collected' },
      { key: 'credit', en: 'Credit (staff)', ar: 'آجل', value: f.credit, column: 3, color: Colors.credit, of: 'collected' },
      { key: 'expenses', en: 'Daily expenses', ar: 'المصروفات اليومية', value: expenses, column: 4, color: Colors.loss, of: 'cash' },
      { key: 'remain', en: 'Net cash left', ar: 'صافي الكاش المتبقي', value: Math.max(f.netCash, 0), column: 4, color: Colors.remain, of: 'cash' },
    ].filter((n) => n.value > 0 || ['gross', 'net', 'collected'].includes(n.key));
    const links: FlowLink[] = [
      { from: 'gross', to: 'voids', value: f.voids },
      { from: 'gross', to: 'discounts', value: f.discounts },
      { from: 'gross', to: 'net', value: f.netSales },
      { from: 'net', to: 'collected', value: f.netSales },
      { from: 'service', to: 'collected', value: f.service },
      { from: 'vat', to: 'collected', value: f.vat },
      { from: 'collected', to: 'cash', value: f.cash },
      { from: 'collected', to: 'card', value: f.card },
      { from: 'collected', to: 'wallet', value: f.wallet },
      { from: 'collected', to: 'apps', value: f.aggregators },
      { from: 'collected', to: 'credit', value: f.credit },
      { from: 'cash', to: 'expenses', value: expenses },
      { from: 'cash', to: 'remain', value: Math.max(f.netCash, 0) },
    ].filter((l) => l.value > 0 && nodes.some((n) => n.key === l.from) && nodes.some((n) => n.key === l.to));
    return { nodes, links };
  });

  // Each column's nodes stacked as tall as their money (one scale for all), each ribbon leaving and
  // reaching its nodes in order.
  protected readonly placed = computed(() => {
    const { nodes, links } = this.graph();
    const columns = Array.from({ length: Columns }, (_, c) => nodes.filter((n) => n.column === c));
    const tallest = Math.max(1, ...columns.map((col) => col.reduce((sum, n) => sum + n.value, 0)));
    const room = Math.max(...columns.map((col) => Height - 90 - Gap * Math.max(0, col.length - 1)));
    const scale = room / tallest;
    const step = (Width - NodeWidth) / (Columns - 1);
    const placedNodes: PlacedNode[] = [];
    for (const col of columns) {
      const used = col.reduce((sum, n) => sum + Math.max(n.value * scale, 2), 0) + Gap * Math.max(0, col.length - 1);
      let y = Math.max(40, (Height - used) / 2);
      for (const n of col) {
        const h = Math.max(n.value * scale, 2);
        placedNodes.push({ ...n, x: n.column * step, y, h });
        y += h + Gap;
      }
    }
    const byKey = new Map(placedNodes.map((n) => [n.key, n]));
    const out = new Map<string, number>();
    const into = new Map<string, number>();
    const placedLinks: PlacedLink[] = links.map((l) => {
      const a = byKey.get(l.from)!;
      const b = byKey.get(l.to)!;
      const width = Math.max(l.value * scale, 1);
      const y0 = a.y + (out.get(a.key) ?? 0) + width / 2;
      const y1 = b.y + (into.get(b.key) ?? 0) + width / 2;
      out.set(a.key, (out.get(a.key) ?? 0) + width);
      into.set(b.key, (into.get(b.key) ?? 0) + width);
      const x0 = a.x + NodeWidth;
      const x1 = b.x;
      const mid = (x0 + x1) / 2;
      return { ...l, width, color: b.key === 'collected' || b.key === 'net' ? a.color : b.color, path: `M${x0},${y0} C${mid},${y0} ${mid},${y1} ${x1},${y1}` };
    });
    // As tall as the lowest label needs (a small step at the very bottom has its three lines below its middle).
    const height = Math.max(Height, ...placedNodes.map((n) => n.y + n.h / 2 + 40));
    return { nodes: placedNodes, links: placedLinks, height };
  });

  protected readonly activeNode = computed(() => this.graph().nodes.find((n) => n.key === this.active()) ?? null);

  protected labelX(n: PlacedNode): number {
    return n.x + NodeWidth + 8;
  }

  protected linked(key: string): boolean {
    const a = this.active();
    return !!a && this.graph().links.some((l) => (l.from === a && l.to === key) || (l.to === a && l.from === key));
  }

  protected name(key: string): string {
    return this.graph().nodes.find((n) => n.key === key)?.en ?? key;
  }

  protected share(n: FlowNode): string | null {
    const whole = this.graph().nodes.find((x) => x.key === n.of)?.value ?? 0;
    if (!whole || n.key === n.of) return null;
    return `${((n.value / whole) * 100).toFixed(1)}%`;
  }

  protected money(value: number): string {
    return this.company.money(value, 0);
  }

  protected describe(): string {
    const f = this.flow();
    return `Gross ${this.money(f.gross)}, voids ${this.money(f.voids)}, discounts ${this.money(f.discounts)}, net ${this.money(f.netSales)}, collected ${this.money(f.collected)}, cash ${this.money(f.cash)}, expenses ${this.money(f.cashExpenses)}, net cash ${this.money(f.netCash)}.`;
  }
}
