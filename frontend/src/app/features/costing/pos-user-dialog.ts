import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatButtonToggleModule } from '@angular/material/button-toggle';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MAT_DIALOG_DATA, MatDialog, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import { MatTooltipModule } from '@angular/material/tooltip';
import { firstValueFrom } from 'rxjs';
import {
  PosAdminApi,
  PosHrEmployee,
  PosHrSource,
  PosPermissionGroup,
  PosUser,
  PosUserRole,
  effectivePosPermissions,
  normalizePosPermissionsForSave,
  posPermissionGroups,
  posRoleDefaults,
  posUserRoles,
} from '../../core/costing/pos-admin';
import { errorMessage } from '../../core/http/error-message';
import { smartMatch } from '../shared/smart-search';

export interface PosUserDialogData {
  user: PosUser | null;
  // The only active manager: never made something else or deactivated here.
  lastManager: boolean;
  focusPermissions?: boolean;
}

// POS user creation & editing:
// - Creating a new POS user runs a 3-step HR-backed wizard matching POS Staff → Add from HR:
//   1. Pick an active employee from HR (no free-text name, already-linked employees disabled)
//   2. Pick a role and fine-tune granular section/sub-section permissions
//   3. Set a 4-digit PIN, optional max discount %, and active state
// - Editing an existing POS user opens the same granular permission tree + PIN/discount/active
//   controls while preserving their HR link (or keeping Name editable for legacy unlinked accounts).
@Component({
  selector: 'app-pos-user-dialog',
  imports: [
    FormsModule,
    MatButtonModule,
    MatButtonToggleModule,
    MatCheckboxModule,
    MatDialogModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    MatProgressBarModule,
    MatSlideToggleModule,
    MatTooltipModule,
  ],
  template: `
    <div class="dlg-head" mat-dialog-title>
      <div class="title-wrap">
        <mat-icon class="title-icon">{{ isCreate ? 'person_add' : 'manage_accounts' }}</mat-icon>
        <div>
          <div class="title-main">{{ isCreate ? 'Add employee from HR · إضافة موظف من شؤون العاملين' : 'Edit POS user · تعديل مستخدم نقطة البيع' }}</div>
          @if (!isCreate && data.user) {
            <div class="title-sub">{{ data.user.name }}</div>
          }
        </div>
      </div>

      @if (isCreate) {
        <nav class="steps" aria-label="Wizard steps">
          <button type="button" class="step" [class.on]="step() === 1" [class.done]="step() > 1" (click)="goToStep(1)">
            <span class="num">1</span>
            <span>Employee · الموظف</span>
          </button>
          <span class="sep" aria-hidden="true">›</span>
          <button type="button" class="step" [class.on]="step() === 2" [class.done]="step() > 2" [disabled]="!selectedHr()" (click)="goToStep(2)">
            <span class="num">2</span>
            <span>Permissions · الصلاحيات</span>
          </button>
          <span class="sep" aria-hidden="true">›</span>
          <button type="button" class="step" [class.on]="step() === 3" [disabled]="!selectedHr()" (click)="goToStep(3)">
            <span class="num">3</span>
            <span>PIN · الرقم السري</span>
          </button>
        </nav>
      }
    </div>

    <mat-dialog-content class="dlg-body">
      <!-- ==================== CREATE WIZARD: STEP 1 (HR EMPLOYEE) ==================== -->
      @if (isCreate && step() === 1) {
        <div class="hr-bar">
          <mat-form-field appearance="outline" class="hr-search" subscriptSizing="dynamic">
            <mat-icon matTextPrefix>search</mat-icon>
            <input matInput [ngModel]="hrQuery()" (ngModelChange)="hrQuery.set($event)" placeholder="Search by name, code, or department · بحث بالاسم أو الكود أو القسم"
              aria-label="Search HR employees" />
            @if (hrQuery()) {
              <button mat-icon-button matSuffix type="button" (click)="hrQuery.set('')" aria-label="Clear search"><mat-icon>close</mat-icon></button>
            }
          </mat-form-field>
          <button mat-stroked-button type="button" class="refresh-btn" (click)="loadHr(true)" [disabled]="hrLoading()" matTooltip="Refresh from HR · تحديث من شؤون العاملين">
            <mat-icon>refresh</mat-icon>
            <span>Refresh · تحديث</span>
          </button>
        </div>

        @if (hrLoading()) {
          <mat-progress-bar mode="indeterminate" />
        }

        @if (hrMessage(); as msg) {
          <div class="notice" [class.warn]="hrSource() === 'Cached'" [class.err]="hrSource() === 'NotLinked' || hrSource() === 'Unreachable'" role="status">
            <mat-icon>{{ hrSource() === 'Cached' ? 'info' : 'link_off' }}</mat-icon>
            <span>{{ msg }}</span>
          </div>
        }

        <div class="emp-list" role="listbox" aria-label="HR employees">
          @for (emp of filteredHr(); track emp.hrEmployeeId) {
            <button type="button" class="emp-card" [class.selected]="selectedHr()?.hrEmployeeId === emp.hrEmployeeId" [class.taken]="emp.hasPosAccount"
              [disabled]="emp.hasPosAccount" (click)="pickEmployee(emp)">
              <div class="emp-info">
                <div class="emp-name">{{ emp.name }}</div>
                <div class="emp-meta">
                  @if (emp.code) {
                    <span class="code-chip">{{ emp.code }}</span>
                  }
                  @if (emp.department) {
                    <span>{{ emp.department }}</span>
                  }
                  @if (emp.branch) {
                    <span>· {{ emp.branch }}</span>
                  }
                  @if (!emp.code && !emp.department && !emp.branch) {
                    <span>HR employee · موظف شؤون عاملين</span>
                  }
                </div>
              </div>
              @if (emp.hasPosAccount) {
                <span class="taken-badge">Has account · لديه حساب</span>
              } @else if (selectedHr()?.hrEmployeeId === emp.hrEmployeeId) {
                <mat-icon class="picked-icon">check_circle</mat-icon>
              }
            </button>
          } @empty {
            @if (!hrLoading()) {
              <p class="empty-msg muted">
                {{ hrEmployees().length ? 'No matching employees found. · لا يوجد موظف مطابق.' : 'No active HR employees available to add. · لا يوجد موظفون نشطون متاحون.' }}
              </p>
            }
          }
        </div>
      }

      <!-- ==================== CREATE STEP 2 OR EDIT MODE: IDENTITY + PERMISSIONS ==================== -->
      @if (!isCreate || step() === 2) {
        @if (isCreate && selectedHr(); as emp) {
          <div class="emp-banner">
            <span class="hr-pill"><mat-icon>badge</mat-icon> HR · شؤون العاملين</span>
            <strong>{{ emp.name }}</strong>
            @if (emp.code || emp.department) {
              <span class="muted small">{{ joinMeta(emp.code, emp.department) }}</span>
            }
          </div>
        }

        @if (!isCreate && data.user; as existing) {
          @if (existing.hrEmployeeId) {
            <div class="emp-banner">
              <span class="hr-pill"><mat-icon>badge</mat-icon> HR · شؤون العاملين</span>
              <strong>{{ existing.name }}</strong>
              @if (existing.employeeCode || existing.department) {
                <span class="muted small">{{ joinMeta(existing.employeeCode, existing.department) }}</span>
              }
            </div>
          } @else {
            <div class="legacy-row">
              <mat-form-field appearance="outline" subscriptSizing="dynamic" class="legacy-name">
                <mat-label>Name · الاسم</mat-label>
                <input matInput [ngModel]="name()" (ngModelChange)="name.set($event)" maxlength="200" aria-label="Name" />
              </mat-form-field>
              <span class="legacy-chip">Legacy · حساب قديم</span>
            </div>
          }
        }

        <div class="section-head">
          <h3 class="sec-title">Role · الدور</h3>
          @if (role() !== 'Manager') {
            <div class="perm-summary-actions">
              <span class="count-chip">{{ grantedCount() }}/{{ totalPermissions() }}</span>
              <button mat-stroked-button type="button" class="reset-btn" (click)="resetRoleDefaults()" [disabled]="matchesRoleDefaults()">
                <mat-icon>restart_alt</mat-icon>
                <span>Role defaults · صلاحيات الدور</span>
              </button>
            </div>
          }
        </div>

        <mat-button-toggle-group class="roles" [value]="role()" (change)="setRole($event.value)" [disabled]="data.lastManager" aria-label="Role"
          hideSingleSelectionIndicator>
          @for (r of roles; track r.value) {
            <mat-button-toggle [value]="r.value">{{ r.en }} · {{ r.ar }}</mat-button-toggle>
          }
        </mat-button-toggle-group>

        @if (data.lastManager) {
          <p class="muted small">The only active POS manager: make someone else a manager first. · هذا آخر مدير نشط لنقطة البيع.</p>
        }

        @if (role() === 'Manager') {
          <div class="manager-note">
            <mat-icon>verified_user</mat-icon>
            <span>A manager has all {{ totalPermissions() }} POS permissions across every section. · المدير يملك جميع الصلاحيات في كل الأقسام ({{ totalPermissions() }}/{{ totalPermissions() }}).</span>
          </div>
        } @else {
          <div class="perm-groups">
            @for (g of groups(); track g.key) {
              <section class="perm-group" [class.open]="isGroupOpen(g.key)">
                <div class="group-head">
                  <button type="button" class="group-toggle" (click)="toggleGroupOpen(g.key)" [attr.aria-expanded]="isGroupOpen(g.key)">
                    <mat-icon class="g-icon">{{ g.icon }}</mat-icon>
                    <span class="g-title">{{ g.titleEn }} <span class="ar">{{ g.titleAr }}</span></span>
                    <span class="g-count" [class.active]="enabledInGroup(g) > 0">{{ enabledInGroup(g) }}/{{ g.items.length }}</span>
                    <mat-icon class="chev">{{ isGroupOpen(g.key) ? 'expand_less' : 'expand_more' }}</mat-icon>
                  </button>
                  <mat-slide-toggle class="g-all" [checked]="allInGroup(g)" (change)="setGroupAll(g, $event.checked)"
                    [aria-label]="'All ' + g.titleEn">
                    All · الكل
                  </mat-slide-toggle>
                </div>

                @if (isGroupOpen(g.key)) {
                  <div class="group-body">
                    @for (item of g.items; track item.key) {
                      <div class="perm-item">
                        <mat-checkbox [checked]="granted().has(item.key)" (change)="togglePermission(item.key)">
                          <span class="p-label">{{ item.labelEn }} · {{ item.labelAr }}</span>
                        </mat-checkbox>
                        @if (item.hintEn || item.hintAr) {
                          <div class="p-hint">{{ joinMeta(item.hintEn, item.hintAr) }}</div>
                        }
                      </div>
                    }
                  </div>
                }
              </section>
            }
          </div>
        }
      }

      <!-- ==================== CREATE STEP 3 OR EDIT MODE: PIN, DISCOUNT, ACTIVE ==================== -->
      @if (!isCreate || step() === 3) {
        @if (isCreate && selectedHr(); as emp) {
          <div class="summary-card">
            <div class="sum-main">
              <span class="hr-pill"><mat-icon>badge</mat-icon> HR</span>
              <strong>{{ emp.name }}</strong>
              @if (emp.code || emp.department) {
                <span class="muted small">{{ joinMeta(emp.code, emp.department) }}</span>
              }
            </div>
            <div class="sum-pills">
              <span class="sum-chip">{{ roleLabel(role()) }}</span>
              <span class="sum-chip">{{ permissionsSummaryLabel() }}</span>
            </div>
          </div>
        }

        <div class="cred-grid">
          <mat-form-field appearance="outline">
            <mat-label>{{ isCreate ? 'PIN · الرقم السري' : 'New PIN · رقم سري جديد' }}</mat-label>
            <input matInput type="password" inputmode="numeric" autocomplete="new-password" maxlength="4"
              [ngModel]="pin()" (ngModelChange)="pin.set($event ?? '')" aria-label="PIN" />
            <mat-hint>{{ isCreate ? 'Four digits · 4 أرقام' : 'Blank keeps current PIN · فارغ يبقي الرقم الحالي' }}</mat-hint>
          </mat-form-field>

          <mat-form-field appearance="outline">
            <mat-label>Max discount % · الحد الأقصى للخصم %</mat-label>
            <input matInput type="number" min="0" max="100" step="1"
              [ngModel]="maxDiscount()" (ngModelChange)="maxDiscount.set($event)" aria-label="Max discount %" />
            <span matTextSuffix>%</span>
            <mat-hint>Blank = POS default limit · فارغ = حد نقطة البيع</mat-hint>
          </mat-form-field>
        </div>

        @if (role() === 'Manager' || email() || data.user?.hasPassword) {
          <div class="cred-grid">
            <mat-form-field appearance="outline">
              <mat-label>Email (optional) · البريد الإلكتروني</mat-label>
              <input matInput type="email" autocomplete="off" maxlength="256"
                [ngModel]="email()" (ngModelChange)="email.set($event ?? '')" aria-label="Email" />
              <mat-hint>For POS back-office login · لتسجيل الدخول إلى لوحة التحكم</mat-hint>
            </mat-form-field>

            <mat-form-field appearance="outline">
              <mat-label>{{ data.user?.hasPassword ? 'New password · كلمة مرور جديدة' : 'Password (optional) · كلمة المرور' }}</mat-label>
              <input matInput type="password" autocomplete="new-password"
                [ngModel]="password()" (ngModelChange)="password.set($event ?? '')" aria-label="Password" />
              <mat-hint>{{ data.user?.hasPassword ? 'Blank keeps current password · فارغ يبقي الحالية' : 'At least 8 characters · 8 أحرف على الأقل' }}</mat-hint>
            </mat-form-field>
          </div>
        }

        <div class="active-row">
          <mat-slide-toggle [checked]="isActive()" (change)="isActive.set($event.checked)" [disabled]="data.lastManager">
            Active · نشط
          </mat-slide-toggle>
        </div>
      }

      @if (problem(); as p) {
        <p class="error" role="alert">{{ p }}</p>
      }
    </mat-dialog-content>

    <mat-dialog-actions align="end" class="dlg-actions">
      @if (isCreate && step() > 1) {
        <button mat-stroked-button type="button" class="back-btn" (click)="goToStep(step() - 1)" [disabled]="saving()">
          <mat-icon>arrow_back</mat-icon> Back · رجوع
        </button>
      }
      <span class="spacer"></span>
      <button mat-button type="button" (click)="ref.close()" [disabled]="saving()">Cancel · إلغاء</button>
      @if (isCreate && step() < 3) {
        <button mat-flat-button type="button" class="next-btn" (click)="nextStep()" [disabled]="step() === 1 && !selectedHr()">
          Next · التالي <mat-icon iconPositionEnd>arrow_forward</mat-icon>
        </button>
      } @else {
        <button mat-flat-button type="button" class="save" (click)="save()" [disabled]="saving()">
          <mat-icon>save</mat-icon> Save · حفظ
        </button>
      }
    </mat-dialog-actions>
  `,
  styleUrl: './costing.scss',
  styles: `
    .dlg-head { display: grid; gap: 10px; padding-bottom: 10px; border-bottom: 1px solid var(--mat-sys-outline-variant); }
    .title-wrap { display: flex; align-items: center; gap: 10px; }
    .title-icon { color: var(--mat-sys-primary); }
    .title-main { font-size: 1.05rem; font-weight: 600; line-height: 1.3; }
    .title-sub { font-size: 0.85rem; color: var(--mat-sys-on-surface-variant); font-weight: 400; }
    .steps { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
    .step { display: inline-flex; align-items: center; gap: 6px; padding: 5px 11px; border: 1px solid var(--mat-sys-outline-variant); border-radius: 999px; background: transparent; color: var(--mat-sys-on-surface-variant); font: inherit; font-size: 0.82rem; cursor: pointer; }
    .step .num { display: inline-grid; place-items: center; width: 20px; height: 20px; border-radius: 50%; background: var(--mat-sys-surface-container-high); font-weight: 600; font-size: 0.78rem; }
    .step.on { border-color: var(--mat-sys-primary); background: var(--mat-sys-primary-container); color: var(--mat-sys-on-primary-container); font-weight: 600; }
    .step.on .num { background: var(--mat-sys-primary); color: var(--mat-sys-on-primary); }
    .step.done { border-color: color-mix(in srgb, var(--mat-sys-primary) 45%, transparent); color: var(--mat-sys-on-surface); }
    .step:disabled { opacity: 0.5; cursor: not-allowed; }
    .sep { color: var(--mat-sys-outline); font-size: 0.9rem; }
    .dlg-body { display: grid; gap: 12px; min-width: min(700px, 90vw); padding-top: 14px !important; }
    .hr-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
    .hr-search { flex: 1 1 280px; }
    .refresh-btn { height: 48px; }
    .notice { display: flex; align-items: flex-start; gap: 8px; padding: 10px 12px; border-radius: 10px; font-size: 0.88rem; background: var(--mat-sys-surface-container); }
    .notice.warn { background: color-mix(in srgb, var(--app-warn, #d97706) 14%, var(--mat-sys-surface)); }
    .notice.err { background: color-mix(in srgb, var(--mat-sys-error) 12%, var(--mat-sys-surface)); color: var(--mat-sys-error); }
    .emp-list { display: grid; gap: 8px; max-height: 340px; overflow-y: auto; padding-inline-end: 2px; }
    .emp-card { display: flex; align-items: center; justify-content: space-between; gap: 10px; width: 100%; padding: 11px 14px; border: 1px solid var(--mat-sys-outline-variant); border-radius: 12px; background: var(--mat-sys-surface-container-lowest, #fff); color: inherit; font: inherit; text-align: start; cursor: pointer; }
    .emp-card:hover:not(:disabled) { border-color: var(--mat-sys-primary); }
    .emp-card.selected { border-color: var(--mat-sys-primary); background: color-mix(in srgb, var(--mat-sys-primary) 8%, var(--mat-sys-surface)); box-shadow: inset 0 0 0 1px var(--mat-sys-primary); }
    .emp-card.taken { opacity: 0.62; background: var(--mat-sys-surface-container-low); cursor: not-allowed; }
    .emp-name { font-weight: 600; font-size: 0.95rem; }
    .emp-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-top: 2px; font-size: 0.82rem; color: var(--mat-sys-on-surface-variant); }
    .code-chip, .legacy-chip, .sum-chip { display: inline-flex; align-items: center; padding: 1px 8px; border-radius: 999px; background: var(--mat-sys-surface-container-high); font-size: 0.78rem; font-weight: 500; }
    .taken-badge { flex: none; padding: 3px 10px; border-radius: 999px; background: var(--mat-sys-surface-container-highest); color: var(--mat-sys-on-surface-variant); font-size: 0.78rem; font-weight: 600; }
    .picked-icon { color: var(--mat-sys-primary); flex: none; }
    .emp-banner { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 9px 12px; border-radius: 10px; background: var(--mat-sys-surface-container-low); border: 1px solid var(--mat-sys-outline-variant); }
    .hr-pill { display: inline-flex; align-items: center; gap: 4px; padding: 2px 9px; border-radius: 999px; background: var(--mat-sys-secondary-container); color: var(--mat-sys-on-secondary-container); font-size: 0.76rem; font-weight: 600; }
    .hr-pill mat-icon { font-size: 14px; width: 14px; height: 14px; }
    .legacy-row { display: flex; align-items: center; gap: 10px; }
    .legacy-name { flex: 1; }
    .section-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; }
    .sec-title { margin: 0; font-size: 0.95rem; font-weight: 600; }
    .perm-summary-actions { display: flex; align-items: center; gap: 8px; }
    .count-chip { padding: 2px 9px; border-radius: 999px; background: var(--mat-sys-primary-container); color: var(--mat-sys-on-primary-container); font-size: 0.8rem; font-weight: 600; font-variant-numeric: tabular-nums; }
    .reset-btn { height: 34px; font-size: 0.82rem; }
    .roles { --mat-standard-button-toggle-height: 42px; flex-wrap: wrap; width: fit-content; }
    .manager-note { display: flex; align-items: center; gap: 8px; padding: 12px 14px; border-radius: 12px; background: var(--mat-sys-secondary-container); color: var(--mat-sys-on-secondary-container); font-size: 0.9rem; }
    .perm-groups { display: grid; gap: 8px; }
    .perm-group { border: 1px solid var(--mat-sys-outline-variant); border-radius: 12px; background: var(--mat-sys-surface-container-lowest, #fff); overflow: hidden; }
    .group-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 6px 12px 6px 8px; background: var(--mat-sys-surface-container-low); }
    .group-toggle { display: flex; align-items: center; gap: 8px; flex: 1; padding: 6px; border: 0; background: transparent; color: inherit; font: inherit; text-align: start; cursor: pointer; }
    .g-icon { color: var(--mat-sys-primary); font-size: 20px; width: 20px; height: 20px; }
    .g-title { font-weight: 600; font-size: 0.92rem; }
    .g-title .ar { font-weight: 400; color: var(--mat-sys-on-surface-variant); margin-inline-start: 4px; }
    .g-count { margin-inline-start: auto; padding: 1px 8px; border-radius: 999px; background: var(--mat-sys-surface-container-high); color: var(--mat-sys-on-surface-variant); font-size: 0.78rem; font-weight: 600; font-variant-numeric: tabular-nums; }
    .g-count.active { background: var(--mat-sys-primary-container); color: var(--mat-sys-on-primary-container); }
    .chev { color: var(--mat-sys-on-surface-variant); }
    .g-all { flex: none; font-size: 0.82rem; }
    .group-body { display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: 6px 14px; padding: 10px 14px; border-top: 1px solid var(--mat-sys-outline-variant); }
    .perm-item { display: grid; gap: 1px; }
    .p-label { font-size: 0.88rem; }
    .p-hint { padding-inline-start: 34px; font-size: 0.76rem; color: var(--mat-sys-on-surface-variant); line-height: 1.3; }
    .summary-card { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; padding: 11px 14px; border-radius: 12px; background: var(--mat-sys-surface-container-low); border: 1px solid var(--mat-sys-outline-variant); }
    .sum-main, .sum-pills { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
    .cred-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(250px, 1fr)); gap: 14px; padding-top: 4px; }
    .active-row { padding: 2px 4px; }
    .empty-msg { padding: 24px 12px; text-align: center; }
    .dlg-actions { display: flex; align-items: center; gap: 8px; }
    .spacer { flex: 1; }
    .small { font-size: 0.85em; }
  `,
})
export class PosUserDialog {
  protected readonly data = inject<PosUserDialogData>(MAT_DIALOG_DATA);
  protected readonly ref = inject(MatDialogRef<PosUserDialog, PosUser>);
  private readonly api = inject(PosAdminApi);

  protected readonly isCreate = !this.data.user;
  protected readonly roles = posUserRoles;

  // Permission schema (starts with built-in 1:1 POS schema, optionally refreshed from backend schema endpoint)
  protected readonly groups = signal<readonly PosPermissionGroup[]>(posPermissionGroups);
  protected readonly roleDefaults = signal<Record<PosUserRole, readonly string[]>>(posRoleDefaults);
  protected readonly totalPermissions = computed(() => this.groups().reduce((sum, g) => sum + g.items.length, 0));

  // Wizard step (create mode only: 1 Employee, 2 Permissions, 3 PIN)
  protected readonly step = signal<1 | 2 | 3>(1);

  // Step 1: HR employees
  protected readonly hrEmployees = signal<PosHrEmployee[]>([]);
  protected readonly hrSource = signal<PosHrSource | null>(null);
  protected readonly hrMessage = signal<string | null>(null);
  protected readonly hrLoading = signal(false);
  protected readonly hrQuery = signal('');
  protected readonly selectedHr = signal<PosHrEmployee | null>(null);
  protected readonly filteredHr = computed(() => {
    const q = this.hrQuery().trim();
    const list = this.hrEmployees();
    return q ? list.filter((e) => smartMatch(q, e.name, e.code ?? '', e.department ?? '', e.branch ?? '')) : list;
  });

  // Form fields (shared between wizard steps 2/3 and edit mode)
  protected readonly name = signal(this.data.user?.name ?? '');
  protected readonly role = signal<PosUserRole>(this.data.user?.role ?? 'Cashier');
  protected readonly granted = signal<Set<string>>(
    new Set<string>(effectivePosPermissions(this.data.user?.role ?? 'Cashier', this.data.user?.permissions ?? null)),
  );
  protected readonly openGroups = signal<Set<string>>(new Set<string>(['service', 'shift', 'actions']));
  protected readonly maxDiscount = signal<number | null>(this.data.user?.maxDiscountPercent ?? null);
  protected readonly isActive = signal(this.data.user?.isActive ?? true);
  protected readonly pin = signal('');
  protected readonly email = signal(this.data.user?.email ?? '');
  protected readonly password = signal('');
  protected readonly saving = signal(false);
  protected readonly problem = signal<string | null>(null);

  protected readonly grantedCount = computed(() => (this.role() === 'Manager' ? this.totalPermissions() : this.granted().size));

  protected readonly matchesRoleDefaults = computed(() => {
    if (this.role() === 'Manager') return true;
    return normalizePosPermissionsForSave(this.role(), this.granted(), this.groups(), this.roleDefaults()) === null;
  });

  constructor() {
    if (this.isCreate) {
      void this.loadHr(false);
    }
    void this.loadPermissionSchema();
  }

  protected async loadHr(refresh: boolean): Promise<void> {
    this.hrLoading.set(true);
    this.problem.set(null);
    try {
      const res = await firstValueFrom(this.api.hrEmployees(refresh));
      this.hrEmployees.set(res.employees ?? []);
      this.hrSource.set(res.source);
      this.hrMessage.set(res.message);
      const picked = this.selectedHr();
      if (picked) {
        const refreshed = (res.employees ?? []).find((e) => e.hrEmployeeId === picked.hrEmployeeId);
        this.selectedHr.set(refreshed && !refreshed.hasPosAccount ? refreshed : null);
      }
    } catch (error) {
      this.hrEmployees.set([]);
      this.hrSource.set('Unreachable');
      this.hrMessage.set(errorMessage(error, 'HR employees could not be loaded. · تعذر تحميل الموظفين من شؤون العاملين.'));
    } finally {
      this.hrLoading.set(false);
    }
  }

  private async loadPermissionSchema(): Promise<void> {
    if (typeof this.api.permissionSchema !== 'function') return;
    try {
      const schema = await firstValueFrom(this.api.permissionSchema());
      if (schema?.groups?.length) {
        this.groups.set(schema.groups);
      }
      if (schema?.roleDefaults) {
        this.roleDefaults.set(schema.roleDefaults);
      }
    } catch {
      // Built-in 1:1 POS permission catalog stays active as fallback.
    }
  }

  protected pickEmployee(emp: PosHrEmployee): void {
    if (emp.hasPosAccount) return;
    this.selectedHr.set(emp);
    this.name.set(emp.name);
    this.problem.set(null);
  }

  protected goToStep(target: number): void {
    if (target < 1 || target > 3) return;
    if (target > 1 && !this.selectedHr()) return;
    this.problem.set(null);
    this.step.set(target as 1 | 2 | 3);
  }

  protected nextStep(): void {
    if (this.step() === 1) {
      if (!this.selectedHr()) {
        this.problem.set('Choose an employee from HR. · اختر موظفاً من شؤون العاملين.');
        return;
      }
      this.goToStep(2);
    } else if (this.step() === 2) {
      this.goToStep(3);
    }
  }

  protected setRole(role: PosUserRole): void {
    this.role.set(role);
    this.granted.set(new Set<string>(this.roleDefaults()[role] ?? posRoleDefaults[role] ?? []));
    this.problem.set(null);
  }

  protected resetRoleDefaults(): void {
    this.granted.set(new Set<string>(this.roleDefaults()[this.role()] ?? posRoleDefaults[this.role()] ?? []));
  }

  protected isGroupOpen(key: string): boolean {
    return this.openGroups().has(key);
  }

  protected toggleGroupOpen(key: string): void {
    const next = new Set(this.openGroups());
    if (!next.delete(key)) next.add(key);
    this.openGroups.set(next);
  }

  protected enabledInGroup(group: PosPermissionGroup): number {
    const set = this.granted();
    return group.items.reduce((count, i) => count + (set.has(i.key) ? 1 : 0), 0);
  }

  protected allInGroup(group: PosPermissionGroup): boolean {
    return group.items.length > 0 && this.enabledInGroup(group) === group.items.length;
  }

  protected setGroupAll(group: PosPermissionGroup, enabled: boolean): void {
    const next = new Set(this.granted());
    for (const item of group.items) {
      if (enabled) next.add(item.key);
      else next.delete(item.key);
    }
    this.granted.set(next);
  }

  protected togglePermission(key: string): void {
    const next = new Set(this.granted());
    if (!next.delete(key)) next.add(key);
    this.granted.set(next);
  }

  protected joinMeta(...parts: (string | null | undefined)[]): string {
    return parts.filter((p): p is string => !!p).join(' · ');
  }

  protected roleLabel(role: PosUserRole): string {
    const r = posUserRoles.find((item) => item.value === role);
    return r ? `${r.en} · ${r.ar}` : role;
  }

  protected permissionsSummaryLabel(): string {
    if (this.role() === 'Manager') {
      return `All permissions (${this.totalPermissions()}/${this.totalPermissions()}) · كل الصلاحيات`;
    }
    return this.matchesRoleDefaults()
      ? `Role defaults (${this.grantedCount()}/${this.totalPermissions()}) · صلاحيات الدور`
      : `Custom (${this.grantedCount()}/${this.totalPermissions()}) · صلاحيات مخصصة`;
  }

  protected async save(): Promise<void> {
    const pin = this.pin().trim();
    const limit = this.maxDiscount();

    if (this.isCreate) {
      const emp = this.selectedHr();
      if (!emp) {
        this.problem.set('Choose an employee from HR. · اختر موظفاً من شؤون العاملين.');
        this.step.set(1);
        return;
      }
      if (!/^\d{4}$/.test(pin)) {
        this.problem.set('A PIN is four digits. · الرقم السري 4 أرقام.');
        return;
      }
    } else {
      if (!this.data.user?.hrEmployeeId && !this.name().trim()) {
        this.problem.set('Name them. · اكتب الاسم.');
        return;
      }
      if (pin && !/^\d{4}$/.test(pin)) {
        this.problem.set('A PIN is four digits. · الرقم السري 4 أرقام.');
        return;
      }
    }

    if (limit !== null && `${limit}` !== '' && (Number(limit) < 0 || Number(limit) > 100)) {
      this.problem.set('The most they may discount is 0% to 100%. · حد الخصم من 0 إلى 100.');
      return;
    }

    const email = this.email().trim();
    const password = this.password();
    if (email && (!email.includes('@') || email.startsWith('@') || email.endsWith('@'))) {
      this.problem.set('Enter a valid email address: name@restaurant.com. · أدخل بريداً إلكترونياً صحيحاً.');
      return;
    }
    if (password && password.length < 8) {
      this.problem.set('A password is 8 characters at least. · كلمة المرور 8 أحرف على الأقل.');
      return;
    }
    if (password && !email) {
      this.problem.set('Enter an email address to sign in with a password. · أدخل البريد الإلكتروني أولاً.');
      return;
    }

    const permissions = normalizePosPermissionsForSave(this.role(), this.granted(), this.groups(), this.roleDefaults());
    const maxDiscountPercent = limit === null || `${limit}` === '' ? null : Number(limit);

    this.saving.set(true);
    this.problem.set(null);
    try {
      const saved = this.isCreate
        ? await firstValueFrom(
            this.api.createUserFromHr({
              hrEmployeeId: this.selectedHr()!.hrEmployeeId,
              role: this.role(),
              permissions,
              maxDiscountPercent,
              isActive: this.isActive(),
              pin,
              email: email || null,
              password: password || null,
            }),
          )
        : await firstValueFrom(
            this.api.saveUser(this.data.user!.id, {
              name: this.data.user!.hrEmployeeId ? this.data.user!.name : this.name().trim(),
              role: this.role(),
              permissions,
              maxDiscountPercent,
              isActive: this.isActive(),
              pin: pin || null,
              hrEmployeeId: this.data.user!.hrEmployeeId ?? null,
              employeeCode: this.data.user!.employeeCode ?? null,
              department: this.data.user!.department ?? null,
              email: email || (this.data.user!.email ? '' : null),
              password: password || null,
            }),
          );
      this.ref.close(saved);
    } catch (error) {
      this.problem.set(errorMessage(error, 'The POS user could not be saved.'));
    } finally {
      this.saving.set(false);
    }
  }
}

export function showPosUserDialog(dialog: MatDialog, data: PosUserDialogData): Promise<PosUser | undefined> {
  return firstValueFrom(
    dialog.open<PosUserDialog, PosUserDialogData, PosUser>(PosUserDialog, { data, width: '760px', maxWidth: '96vw', autoFocus: 'dialog' }).afterClosed(),
  );
}
