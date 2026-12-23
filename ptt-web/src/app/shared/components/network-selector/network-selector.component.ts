import { Component, ElementRef, HostListener, inject, signal, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { StateService } from '@core/services/state.service';
import { IconComponent } from '@shared/components/icon/icon.component';
import { ButtonComponent } from '@shared/components/button/button.component';

@Component({
  selector: 'app-network-selector',
  standalone: true,
  imports: [CommonModule, IconComponent, ButtonComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'block',
    '(document:keydown.escape)': 'onEscape($event)'
  },
  template: `
    <div class="relative block" [style.zIndex]="isOpen() ? '85' : null">
      <button
        type="button"
        app-button
        variant="cancel"
        (click)="toggle($event)"
        class="w-10 h-10 !p-0 shrink-0 flex items-center justify-center"
        title="Chọn nhanh mạng lưới"
      >
        <app-icon name="globe" class="w-5 h-5" />
      </button>

      @if (isOpen()) {
        <div
          class="fixed top-[4.25rem] left-4 right-4 sm:absolute sm:top-full sm:right-0 sm:left-auto sm:mt-2 sm:w-80 bg-white dark:bg-slate-900 border border-slate-200/50 dark:border-slate-800/50 rounded-2xl shadow-lg z-[85] overflow-hidden py-3"
        >
          <div class="px-4 pb-1.5 mb-1 border-b border-slate-100 dark:border-slate-800/60 select-none">
            <span class="text-[12px] font-black text-slate-400 dark:text-slate-500 uppercase tracking-widest block text-center">
              -- Chọn nhanh mạng phổ biến nhất --
            </span>
          </div>
          <div class="px-2">
            @for (chain of stateService.availableChains(); track chain.chainId) {
              <button
                type="button"
                (click)="selectNetwork($event, +chain.chainId)"
                [class.bg-primary/10]="isActive(chain.chainId)"
                [class.dark:bg-primary/20]="isActive(chain.chainId)"
                class="w-full flex items-center justify-between px-3 py-2 rounded-xl text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800/60 transition-all cursor-pointer group"
              >
                <div class="flex items-center gap-3">
                  <span
                    [style.backgroundColor]="chain.color || '#94a3b8'"
                    class="w-3 h-3 rounded-full inline-block shadow-sm flex-shrink-0"
                  ></span>
                  <span class="group-hover:text-primary dark:group-hover:text-primary transition-colors">
                    {{ chain.name.replace(' Mainnet', '') }}
                  </span>
                </div>
                <span class="text-sm font-mono font-semibold text-slate-400 dark:text-slate-500">
                  {{ chain.chainId }}
                </span>
              </button>
            }
          </div>
        </div>
      }
    </div>
  `
})
export class NetworkSelectorComponent {
  public readonly stateService = inject(StateService);
  private readonly elementRef = inject(ElementRef);
  public readonly isOpen = signal<boolean>(false);

  public isActive(chainId: string | number): boolean {
    const active = this.stateService.isConnected()
      ? this.stateService.chainId()
      : Number(this.stateService.configuredChainId());
    return Number(active) === Number(chainId);
  }

  public toggle(event: Event): void {
    event.stopPropagation();
    this.isOpen.update(v => !v);
  }

  public selectNetwork(event: Event, chainId: number): void {
    event.stopPropagation();
    this.isOpen.set(false);
    setTimeout(async () => {
      await this.stateService.switchNetwork(chainId);
    }, 50);
  }

  public onEscape(event?: Event): void {
    if (this.isOpen()) {
      event?.preventDefault();
      this.isOpen.set(false);
    }
  }

  @HostListener('document:click', ['$event'])
  public onDocumentClick(event: MouseEvent): void {
    if (this.isOpen() && !this.elementRef.nativeElement.contains(event.target)) {
      this.isOpen.set(false);
    }
  }
}
