import { Component, DestroyRef, Inject, computed, inject, signal, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { MODAL_DATA, ModalRef } from '@core/services/modal-ref';
import { IconComponent } from '@shared/components/icon/icon.component';
import { ButtonComponent } from '@shared/components/button/button.component';
import { getExplorerName, getExplorerTxUrl } from '@core/utils/blockchain.utils';
import { TxSuccessModalData } from './tx-success-modal.types';

@Component({
  selector: 'app-tx-success-modal',
  standalone: true,
  imports: [CommonModule, IconComponent, ButtonComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block' },
  template: `
    <div class="space-y-5 text-center">
      <div class="w-12 h-12 rounded-2xl bg-emerald-500/10 text-emerald-500 flex items-center justify-center mx-auto">
        <app-icon name="check" class="w-6 h-6" strokeWidth="2.5" />
      </div>

      <div class="space-y-1.5">
        <h3 class="text-lg font-extrabold text-slate-900 dark:text-white">
          {{ data.title || 'Giao dịch đã được gửi' }}
        </h3>
        <p class="text-sm text-slate-500 dark:text-slate-400">
          {{ data.subtitle || 'Giao dịch của bạn đang được xác nhận trên blockchain.' }}
        </p>
      </div>

      <div class="space-y-3 rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200/60 dark:border-slate-800/60 p-4 text-xs text-left">
        @if (data.amount) {
          <div class="flex items-center justify-between gap-2">
            <span class="font-semibold text-slate-400 uppercase tracking-wider">Số lượng</span>
            <span class="font-extrabold text-slate-900 dark:text-white">
              {{ data.amount }} {{ data.symbol || 'BNB' }}
            </span>
          </div>
        }
        <div class="flex items-center justify-between gap-2">
          <span class="font-semibold text-slate-400 uppercase tracking-wider">Mạng lưới</span>
          <span class="font-bold text-slate-700 dark:text-slate-200">
            {{ data.networkName || explorerName() }}
          </span>
        </div>
        @if (data.toAddress) {
          <div class="flex items-center justify-between gap-2">
            <span class="font-semibold text-slate-400 uppercase tracking-wider">Địa chỉ nhận</span>
            <span class="font-mono font-bold text-slate-700 dark:text-slate-200 truncate max-w-[200px]">
              {{ data.toAddress }}
            </span>
          </div>
        }
        <div class="pt-2 border-t border-slate-200/60 dark:border-slate-800/60 space-y-1.5">
          <span class="font-semibold text-slate-400 uppercase tracking-wider block">Mã giao dịch (Tx Hash)</span>
          <div class="flex items-center justify-between gap-2 bg-white dark:bg-slate-900 px-3 py-2 rounded-lg border border-slate-200/60 dark:border-slate-800">
            <span class="font-mono text-[11px] text-slate-700 dark:text-slate-300 truncate">{{ data.txHash }}</span>
            <button
              type="button"
              (click)="copyHash()"
              class="shrink-0 text-[11px] font-bold text-primary hover:opacity-80 cursor-pointer"
            >
              {{ isCopied() ? 'Đã chép' : 'Sao chép' }}
            </button>
          </div>
        </div>
      </div>

      <div class="flex items-center gap-3">
        <a
          [href]="explorerUrl()"
          target="_blank"
          rel="noopener noreferrer"
          app-button
          variant="cancel"
          class="flex-1 h-10 text-xs font-bold flex items-center justify-center"
        >
          Xem trên {{ explorerName() }}
        </a>
        <button
          type="button"
          app-button
          variant="primary"
          (click)="close()"
          class="flex-1 h-10 text-xs font-bold"
        >
          {{ data.confirmText || 'Đóng' }}
        </button>
      </div>
    </div>
  `
})
export class TxSuccessModalComponent {
  private readonly destroyRef = inject(DestroyRef);
  private copiedTimer: ReturnType<typeof setTimeout> | null = null;

  public readonly isCopied = signal<boolean>(false);

  public readonly explorerUrl = computed(() => getExplorerTxUrl(this.data.chainId, this.data.txHash));
  public readonly explorerName = computed(() => getExplorerName(this.data.chainId));

  constructor(
    @Inject(MODAL_DATA) public readonly data: TxSuccessModalData,
    private readonly modalRef: ModalRef<void>
  ) {
    this.destroyRef.onDestroy(() => {
      if (this.copiedTimer !== null) {
        clearTimeout(this.copiedTimer);
        this.copiedTimer = null;
      }
    });
  }

  public close(): void {
    this.modalRef.close();
  }

  public copyHash(): void {
    const hash = this.data?.txHash;
    if (!hash) return;
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      navigator.clipboard
        .writeText(hash)
        .then(() => this.triggerCopiedState())
        .catch(() => this.fallbackCopyText(hash));
    } else {
      this.fallbackCopyText(hash);
    }
  }

  private fallbackCopyText(text: string): void {
    if (typeof document === 'undefined') return;
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    try {
      document.execCommand('copy');
      this.triggerCopiedState();
    } finally {
      document.body.removeChild(textarea);
    }
  }

  private triggerCopiedState(): void {
    this.isCopied.set(true);
    if (this.copiedTimer !== null) clearTimeout(this.copiedTimer);
    this.copiedTimer = setTimeout(() => {
      this.isCopied.set(false);
      this.copiedTimer = null;
    }, 2000);
  }
}
