import { Injectable, signal, inject, effect } from '@angular/core';
import { createAppKit, type AppKit } from '@reown/appkit';
import { EthersAdapter } from '@reown/appkit-adapter-ethers';
import { bsc, bscTestnet } from '@reown/appkit/networks';
import { ModalController, RouterController } from '@reown/appkit-controllers';
import { BrowserProvider, JsonRpcProvider, formatEther, parseEther, hexlify, toUtf8Bytes, isAddress } from 'ethers';
import { environment } from '@environments/environment';
import { ThemeService } from './theme.service';
import { ToastService } from './toast.service';
import { ModalService } from './modal.service';
import { POPULAR_CHAINS, getAllRpcUrls } from '../utils/blockchain.utils';

export interface ExecuteTxOptions {
  title?: string;
  subtitle?: string;
  amount?: string;
  symbol?: string;
  toAddress?: string | null;
  confirmText?: string;
  chainId?: number | string;
  networkName?: string;
  skipSuccessModal?: boolean;
  skipErrorToast?: boolean;
  onSuccess?: (receipt: any) => void;
  onError?: (error: any) => void;
}

class CustomEthersAdapter extends EthersAdapter {
  constructor(private readonly service: Web3Service) {
    super();
  }

  override async connect(params: any): Promise<any> {
    if (params?.provider) {
      this.service.wrapProviderAutoAdd(params.provider);
    }
    const connectors = (this as any).connectors as any[] | undefined;
    const connector = connectors?.find((c: any) => c.id === params?.id);
    if (connector?.provider) {
      this.service.wrapProviderAutoAdd(connector.provider);
    }
    if (typeof window !== 'undefined' && (window as any).ethereum) {
      this.service.wrapProviderAutoAdd((window as any).ethereum);
    }

    try {
      return await super.connect(params);
    } catch (err: any) {
      const errStr = (err?.message || err?.reason || '').toLowerCase();
      if (
        errStr.includes('switch network failed') ||
        errStr.includes('4902') ||
        errStr.includes('unrecognized')
      ) {
        const targetId = params?.chainId;
        const prov =
          params?.provider ||
          connector?.provider ||
          (typeof window !== 'undefined' ? (window as any).ethereum : null);
        if (targetId && prov) {
          const added = await this.service.addNetworkToWallet(targetId, prov);
          if (added) {
            return await super.connect(params);
          }
        }
      }
      throw err;
    }
  }
}

@Injectable({
  providedIn: 'root'
})
export class Web3Service {
  private modal!: AppKit;

  public readonly isEnabled: boolean = true;

  public address = signal<string | null>(
    (typeof window !== 'undefined' && typeof localStorage !== 'undefined' && localStorage.getItem('ptt_web3_last_address')) || null
  );
  public chainId = signal<number | null>(null);
  public isConnected = signal<boolean>(
    typeof window !== 'undefined' && typeof localStorage !== 'undefined' && localStorage.getItem('ptt_web3_was_connected') === 'true'
  );
  public balance = signal<string>('0.0000');
  public isBalanceLoading = signal<boolean>(false);
  public chainSymbol = signal<string>('BNB');
  public networkName = signal<string>('Unknown Network');
  public isWrongChain = signal<boolean>(false);
  public txSpeed = signal<'default' | 'fast' | 'custom'>('default');
  public gasMultiplier = signal<number>(2);
  public showWrongChainModal = signal<boolean>(false);

  public readonly configuredChainId = signal<string>(
    (typeof window !== 'undefined' && typeof localStorage !== 'undefined' && localStorage.getItem('angular_web3_configured_chain_id')) || environment.defaultChainId || '56'
  );

  public readonly POPULAR_CHAINS = POPULAR_CHAINS;

  private hasConfirmedConnectionInCurrentSession = false;
  private sessionRestoreTimeout: any = null;
  private balanceRequestSeq = 0;
  private balanceChainId = signal<number | null>(null);
  private inFlightBalanceKey: string | null = null;
  private inFlightBalancePromise: Promise<void> | null = null;
  private boundProviders = new WeakSet<object>();
  private isSwitchingNetwork = false;
  private isSyncingSavedNetwork = false;

  public readonly supportedChains = [bsc, bscTestnet].map(chain => {
    const popular = POPULAR_CHAINS.find(c => Number(c.chainId) === Number(chain.id));
    const rpcList = getAllRpcUrls(chain.id);
    if (popular) {
      return {
        ...chain,
        rpcUrls: {
          ...chain.rpcUrls,
          default: { http: rpcList.length > 0 ? rpcList : [popular.rpcUrl] }
        },
        blockExplorers: {
          ...chain.blockExplorers,
          default: { name: popular.name, url: popular.explorerUrl }
        }
      };
    }
    return chain;
  });

  private readonly themeService = inject(ThemeService);
  private readonly toastService = inject(ToastService);
  private readonly modalService = inject(ModalService);

  constructor() {
    if (!this.isEnabled) {
      return;
    }
    this.initAppKit();
    this.setupThemeSync();

    effect(() => {
      if (this.isConnected() && this.address()) {
        this.closeConnectModalIfOpen();
      }
    });

    effect(() => {
      const isConn = this.isConnected();
      const confId = this.configuredChainId();
      if (!isConn) {
        const popular = POPULAR_CHAINS.find(c => c.chainId === confId);
        this.networkName.set(popular ? popular.name : 'Unknown Network');
        this.chainSymbol.set(this.getChainSymbol(Number(confId)));
      }
    });

    effect(() => {
      const chain = this.configuredChainId();
      if (typeof window !== 'undefined' && typeof localStorage !== 'undefined' && chain) {
        localStorage.setItem('angular_web3_configured_chain_id', chain);
        localStorage.setItem('@appkit/active_caip_network_id', `eip155:${chain}`);
      }
    });

    if (typeof window !== 'undefined' && this.isConnected()) {
      this.sessionRestoreTimeout = setTimeout(() => {
        if (!this.hasConfirmedConnectionInCurrentSession) {
          this.clearConnectionState(false);
        }
      }, 2500);
    }
  }

  public wrapProviderAutoAdd(provider: any): void {
    if (!provider || typeof provider.request !== 'function' || provider.__chainAutoAddWrapped) {
      return;
    }

    const originalRequest = provider.request.bind(provider);
    provider.__chainAutoAddWrapped = true;

    provider.request = async (args: { method: string; params?: any[] }) => {
      if (args?.method === 'wallet_switchEthereumChain') {
        try {
          return await originalRequest(args);
        } catch (switchErr: any) {
          const isUnrecognized =
            switchErr?.code === 4902 ||
            switchErr?.info?.error?.code === 4902 ||
            switchErr?.data?.originalError?.code === 4902 ||
            switchErr?.cause?.code === 4902 ||
            switchErr?.message?.toLowerCase().includes('unrecognized') ||
            switchErr?.message?.toLowerCase().includes('try adding the chain') ||
            switchErr?.message?.toLowerCase().includes('wallet_addethereumchain');

          if (isUnrecognized) {
            const hexChainId = args.params?.[0]?.chainId;
            const targetId = hexChainId ? parseInt(hexChainId, 16) : null;
            if (targetId) {
              const added = await this.addNetworkToWallet(targetId, provider);
              if (added) {
                return await originalRequest(args);
              }
            }
          }
          throw switchErr;
        }
      }
      return await originalRequest(args);
    };

    if (Array.isArray(provider.providers)) {
      provider.providers.forEach((p: any) => this.wrapProviderAutoAdd(p));
    }
  }

  private clearConnectionState(showToast = false): void {
    this.balanceRequestSeq++;
    this.inFlightBalanceKey = null;
    this.inFlightBalancePromise = null;
    this.balanceChainId.set(null);
    if (typeof window !== 'undefined' && typeof localStorage !== 'undefined') {
      localStorage.removeItem('ptt_web3_last_address');
      localStorage.removeItem('ptt_web3_was_connected');
    }
    this.address.set(null);
    this.isConnected.set(false);
    this.balance.set('0.0000');
    this.isBalanceLoading.set(false);
    this.chainId.set(null);
    this.networkName.set('Unknown Network');
    this.isWrongChain.set(false);
    this.showWrongChainModal.set(false);

    if (showToast) {
      this.toastService.showToast('Đã ngắt kết nối ví!', 'error');
    }
  }

  private persistConfiguredChainId(chainId: number | string): void {
    const idStr = chainId.toString();
    this.configuredChainId.set(idStr);
    if (typeof window !== 'undefined' && typeof localStorage !== 'undefined') {
      localStorage.setItem('angular_web3_configured_chain_id', idStr);
      localStorage.setItem('@appkit/active_caip_network_id', `eip155:${idStr}`);
    }
  }

  private withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Timeout after ${timeoutMs}ms`)), timeoutMs);
      promise.then(
        value => { clearTimeout(timer); resolve(value); },
        err => { clearTimeout(timer); reject(err); }
      );
    });
  }

  private parseHexBigInt(raw: unknown): bigint | null {
    if (typeof raw === 'bigint') return raw;
    if (typeof raw === 'string') {
      const trimmed = raw.trim();
      if (/^0x[0-9a-fA-F]+$/.test(trimmed)) return BigInt(trimmed);
      if (/^\d+$/.test(trimmed)) return BigInt(trimmed);
    }
    return null;
  }

  public getChainSymbol(chainId: number | string | null | undefined): string {
    const idNum = Number(chainId);
    if (!Number.isFinite(idNum) || idNum <= 0) return 'BNB';
    const supported = this.supportedChains.find(c => Number(c.id) === idNum);
    const nativeSymbol = (supported as any)?.nativeCurrency?.symbol;
    if (nativeSymbol) return nativeSymbol;
    if (idNum === 97) return 'tBNB';
    if (idNum === 56) return 'BNB';
    return 'ETH';
  }

  private getChainNativeCurrency(chainId: number): { name: string; symbol: string; decimals: number } {
    const supported = this.supportedChains.find(c => Number(c.id) === chainId);
    const native = (supported as any)?.nativeCurrency;
    if (native?.symbol && native?.name) {
      return { name: native.name, symbol: native.symbol, decimals: native.decimals || 18 };
    }
    if (chainId === 97) return { name: 'BNB', symbol: 'tBNB', decimals: 18 };
    if (chainId === 56) return { name: 'BNB', symbol: 'BNB', decimals: 18 };
    return { name: 'Ether', symbol: 'ETH', decimals: 18 };
  }

  private async readProviderChainId(provider: any, timeoutMs = 2000): Promise<number | null> {
    if (!provider || typeof provider.request !== 'function') return null;
    try {
      const raw = await this.withTimeout(provider.request({ method: 'eth_chainId' }), timeoutMs);
      const parsed = this.parseProviderChainId(raw);
      return parsed && parsed > 0 ? parsed : null;
    } catch {
      return null;
    }
  }

  private async waitForProviderChain(provider: any, targetChainId: number, maxWaitMs = 2000): Promise<number | null> {
    const deadline = Date.now() + maxWaitMs;
    let current = await this.readProviderChainId(provider);
    while (current !== targetChainId && Date.now() < deadline) {
      await new Promise(r => setTimeout(r, 150));
      current = await this.readProviderChainId(provider);
    }
    return current;
  }

  private bindProviderEvents(provider: any): void {
    if (!provider || typeof provider !== 'object' || typeof provider.on !== 'function') return;
    if (this.boundProviders.has(provider)) return;
    this.boundProviders.add(provider);

    provider.on('chainChanged', (rawChainId: unknown) => {
      if (this.isSwitchingNetwork) return;
      const nextChainId = this.parseProviderChainId(rawChainId);
      if (!nextChainId || nextChainId <= 0 || !this.isConnected()) return;
      this.persistConfiguredChainId(nextChainId);
      this.checkAndUpdateNetworkState(nextChainId, true);
      void this.updateBalanceAndNetwork(nextChainId);
    });

    provider.on('accountsChanged', (accounts: unknown) => {
      if (!Array.isArray(accounts)) return;
      if (accounts.length === 0) {
        if (this.hasConfirmedConnectionInCurrentSession) {
          this.hasConfirmedConnectionInCurrentSession = false;
          this.clearConnectionState(true);
        }
        return;
      }
      const nextAddress = typeof accounts[0] === 'string' ? accounts[0] : null;
      if (nextAddress && nextAddress !== this.address()) {
        this.address.set(nextAddress);
        this.balanceChainId.set(null);
        this.isBalanceLoading.set(true);
        if (typeof window !== 'undefined' && typeof localStorage !== 'undefined') {
          localStorage.setItem('ptt_web3_last_address', nextAddress);
        }
        void this.updateBalanceAndNetwork();
      }
    });
  }

  public async handleAppKitNetworkChange(networkState: { chainId?: number | string | null }): Promise<void> {
    if (this.isSwitchingNetwork) return;

    if (this.isConnected()) {
      const walletProvider = this.modal?.getWalletProvider();
      if (!walletProvider) return;
      this.wrapProviderAutoAdd(walletProvider);
      this.bindProviderEvents(walletProvider);

      const providerChainId = await this.readProviderChainId(walletProvider);
      if (providerChainId === null) return;

      const prevChainId = this.chainId();
      this.checkAndUpdateNetworkState(providerChainId, prevChainId !== null && prevChainId !== providerChainId);
      this.persistConfiguredChainId(providerChainId);
      void this.updateBalanceAndNetwork(providerChainId);
      return;
    }

    const appKitChainId = networkState.chainId ? Number(networkState.chainId) : null;
    const savedChainId = Number(this.configuredChainId()) || Number(environment.defaultChainId) || 56;
    if (appKitChainId && appKitChainId !== savedChainId) {
      const savedNetwork = this.supportedChains.find(c => Number(c.id) === savedChainId);
      if (savedNetwork && this.modal && !this.isSyncingSavedNetwork) {
        this.isSyncingSavedNetwork = true;
        try { await this.modal.switchNetwork(savedNetwork as any); } catch {} finally { this.isSyncingSavedNetwork = false; }
      }
    }
  }

  private async fetchBalanceFromRpcUrls(chainId: number, address: string, timeoutMs = 3500): Promise<bigint | null> {
    if (typeof fetch !== 'function') return null;
    const rpcUrls = getAllRpcUrls(chainId);
    if (rpcUrls.length === 0) return null;

    const controllers = rpcUrls.map(() => new AbortController());
    const timers = controllers.map(c => setTimeout(() => { try { c.abort(); } catch {} }, timeoutMs));

    const requests = rpcUrls.map(async (rpcUrl, index) => {
      const response = await fetch(rpcUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_getBalance', params: [address, 'latest'] }),
        signal: controllers[index].signal
      });
      if (!response.ok) throw new Error(`RPC HTTP ${response.status}`);
      const payload = await response.json();
      const parsed = this.parseHexBigInt(payload?.result);
      if (parsed !== null) return parsed;
      throw new Error('Invalid RPC balance response');
    });

    try {
      return await new Promise<bigint | null>(resolve => {
        let settled = false;
        let failedCount = 0;
        requests.forEach(req => {
          req.then(
            val => { if (!settled) { settled = true; resolve(val); } },
            () => { failedCount++; if (!settled && failedCount === requests.length) { settled = true; resolve(null); } }
          );
        });
      });
    } finally {
      timers.forEach(t => clearTimeout(t));
      controllers.forEach(c => { try { c.abort(); } catch {} });
    }
  }

  private async fetchBalanceForChain(address: string, chainId: number, walletProvider: any): Promise<bigint | null> {
    const rpcBalance = await this.fetchBalanceFromRpcUrls(chainId, address);
    if (rpcBalance !== null) return rpcBalance;

    if (walletProvider && typeof walletProvider.request === 'function') {
      const beforeChainId = await this.readProviderChainId(walletProvider);
      if (beforeChainId !== null && beforeChainId !== chainId) return null;
      try {
        const raw = await this.withTimeout(
          walletProvider.request({ method: 'eth_getBalance', params: [address, 'latest'] }),
          3500
        );
        const afterChainId = await this.readProviderChainId(walletProvider);
        if (afterChainId !== null && afterChainId !== chainId) return null;
        const parsed = this.parseHexBigInt(raw);
        if (parsed !== null) return parsed;
      } catch {
        try {
          const ethersProvider = new BrowserProvider(walletProvider as any);
          const balanceVal = await this.withTimeout(ethersProvider.getBalance(address), 3500);
          const afterChainId = await this.readProviderChainId(walletProvider);
          if (afterChainId !== null && afterChainId !== chainId) return null;
          return balanceVal;
        } catch (err) {
          console.warn('[Web3] Error reading balance from wallet provider:', err);
        }
      }
    }
    return null;
  }

  private setupThemeSync(): void {
    effect(() => {
      const isDark = this.themeService.isDarkMode();
      if (this.modal) {
        try {
          this.modal.setThemeMode(isDark ? 'dark' : 'light');
        } catch (e) {
          console.warn('[Web3] Failed to sync theme mode to AppKit:', e);
        }
      }
    });
  }

  public closeConnectModalIfOpen(): void {
    try {
      if (typeof window === 'undefined') return;
      if (ModalController.state.open) {
        const view = RouterController.state.view;
        if (!view || view.startsWith('Connect') || view === 'AllWallets') {
          ModalController.close();
          this.modal?.close();
        }
      }
    } catch (e) {
      console.warn('[Web3] Error closing connect modal:', e);
    }
  }

  public getOrderedAppKitNetworks(chainId: number | string = this.configuredChainId()): any[] {
    const targetId = Number(chainId) || Number(environment.defaultChainId) || 56;
    const defaultChain = this.supportedChains.find(c => Number(c.id) === targetId) || this.supportedChains[0];
    return [
      defaultChain,
      ...this.supportedChains.filter(c => Number(c.id) !== Number(defaultChain.id))
    ];
  }

  private async initAppKit(): Promise<void> {
    if (typeof window === 'undefined') return;

    if ((window as any).ethereum) {
      this.wrapProviderAutoAdd((window as any).ethereum);
    }
    window.addEventListener('eip6963:announceProvider', (event: any) => {
      if (event?.detail?.provider) {
        this.wrapProviderAutoAdd(event.detail.provider);
      }
    });

    const projectId = environment.walletConnectProjectId;
    if (!projectId) {
      console.warn('[Web3] walletConnectProjectId is missing in environment configuration.');
      return;
    }

    const isDark = this.themeService.isDarkMode();
    const currentConfiguredId = Number(this.configuredChainId()) || Number(environment.defaultChainId) || 56;
    const orderedNetworks = this.getOrderedAppKitNetworks(currentConfiguredId);
    const defaultChain = orderedNetworks[0];

    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('@appkit/active_caip_network_id', `eip155:${Number(defaultChain.id)}`);
    }

    this.modal = createAppKit({
      adapters: [new CustomEthersAdapter(this)],
      networks: orderedNetworks as any,
      defaultNetwork: defaultChain as any,
      allowUnsupportedChain: true,
      metadata: {
        name: 'PTT DApp',
        description: 'PTT DApp Application Framework',
        url: window.location.origin,
        icons: [window.location.origin + '/assets/logo.svg']
      },
      projectId,
      themeMode: isDark ? 'dark' : 'light',
      allWallets: 'SHOW',
      featuredWalletIds: [
        '4622a2b2d6af1c9844944291e5e7351a6aa24cd7b23099efac1b2fd875da31a0'
      ],
      excludeWalletIds: [
        '26a582067b4f960e9104768704ec6fa642970450acefa04c782dbbccc575b3b8'
      ],
      features: {
        email: false,
        socials: false,
        analytics: false,
        reownAuthentication: false
      },
      enableCoinbase: false
    } as any);

    this.modal.subscribeAccount(async (accountState) => {
      const hasAddress = !!accountState.address;

      if (hasAddress && accountState.isConnected) {
        if (this.sessionRestoreTimeout) {
          clearTimeout(this.sessionRestoreTimeout);
          this.sessionRestoreTimeout = null;
        }
        this.hasConfirmedConnectionInCurrentSession = true;

        const nextAddress = accountState.address || null;
        const addressChanged = nextAddress !== this.address();
        this.address.set(nextAddress);
        this.isConnected.set(true);

        if (addressChanged) {
          this.balanceChainId.set(null);
          this.isBalanceLoading.set(true);
        }

        if (typeof window !== 'undefined' && typeof localStorage !== 'undefined') {
          localStorage.setItem('ptt_web3_last_address', nextAddress || '');
          localStorage.setItem('ptt_web3_was_connected', 'true');
        }

        const walletProvider = this.modal?.getWalletProvider();
        if (walletProvider) {
          this.wrapProviderAutoAdd(walletProvider);
          this.bindProviderEvents(walletProvider);
        }

        this.closeConnectModalIfOpen();
        void this.updateBalanceAndNetwork();
      } else if (!hasAddress) {
        if (this.hasConfirmedConnectionInCurrentSession) {
          this.hasConfirmedConnectionInCurrentSession = false;
          this.clearConnectionState(true);
        } else if (!this.isConnected()) {
          this.clearConnectionState(false);
        }
      }
    });

    this.modal.subscribeNetwork((networkState) => {
      void this.handleAppKitNetworkChange(networkState);
    });

    RouterController.subscribeKey('view', (view) => {
      if (this.isConnected() && this.address()) {
        if (view && (view.startsWith('Connect') || view === 'AllWallets')) {
          this.closeConnectModalIfOpen();
        }
      }
    });

    this.modal.subscribeEvents(async (event: any) => {
      const eventName = event.data?.event;
      if (eventName === 'CONNECT_SUCCESS') {
        this.closeConnectModalIfOpen();
      }
      const errorMsg = event.data?.properties?.message || event.data?.error || '';
      const isConnectionError =
        eventName === 'CONNECT_ERROR' ||
        errorMsg.toString().toLowerCase().includes('declined') ||
        errorMsg.toString().toLowerCase().includes('active');

      if (isConnectionError) {
        console.warn('[Web3] Connection error or session stall detected in AppKit:', errorMsg || eventName);
        try {
          await this.clearWalletConnectStorage();
          if (errorMsg.toString().toLowerCase().includes('session') || errorMsg.toString().toLowerCase().includes('proposal')) {
            await this.modal.disconnect();
          }
        } catch {}
      }
    });
  }

  private checkAndUpdateNetworkState(chainId: number, showToastAlert = true): void {
    const prevChainId = this.chainId();
    const prevWrongChain = this.isWrongChain();

    this.chainId.set(chainId);

    const isChainChanged = prevChainId !== null && prevChainId !== chainId;
    const isBalanceStaleForChain = this.balanceChainId() !== null && this.balanceChainId() !== chainId;
    if (isChainChanged || isBalanceStaleForChain) {
      this.balanceChainId.set(null);
      this.isBalanceLoading.set(true);
    }

    const supportedChain = this.supportedChains.find(c => Number(c.id) === chainId);
    const isSupported = !!supportedChain;
    this.isWrongChain.set(!isSupported);

    if (isSupported) {
      this.networkName.set(supportedChain.name);
      this.chainSymbol.set(this.getChainSymbol(chainId));
      this.showWrongChainModal.set(false);
      if (prevWrongChain) {
        try { this.modal.close(); } catch {}
      }
      if (showToastAlert && isChainChanged) {
        this.toastService.showToast(`Đã chuyển sang mạng ${supportedChain.name}!`, 'success');
      }

      const isTestnet = !!supportedChain.testnet || supportedChain.name.toLowerCase().includes('sepolia') || supportedChain.name.toLowerCase().includes('testnet');
      this.txSpeed.set(isTestnet ? 'fast' : 'default');
    } else {
      const popular = POPULAR_CHAINS.find(c => Number(c.chainId) === chainId);
      this.networkName.set(popular ? popular.name : 'Mạng không hỗ trợ');
      this.chainSymbol.set(this.getChainSymbol(chainId));
      if (this.isConnected()) {
        this.showWrongChainModal.set(true);
        if (showToastAlert && (!prevWrongChain || isChainChanged)) {
          this.toastService.showToast('Mạng hiện tại không được hỗ trợ!', 'error');
        }
      } else {
        this.showWrongChainModal.set(false);
      }

      const isTestnet = popular
        ? popular.name.toLowerCase().includes('sepolia') || popular.name.toLowerCase().includes('testnet')
        : (chainId === 421614 || chainId === 97 || chainId === 43113 || chainId === 11155111);
      this.txSpeed.set(isTestnet ? 'fast' : 'default');
    }
  }

  public async updateBalanceAndNetwork(expectedChainId?: number): Promise<void> {
    const currentAddress = this.address();
    if (!currentAddress) {
      this.balanceRequestSeq++;
      this.inFlightBalanceKey = null;
      this.inFlightBalancePromise = null;
      this.balanceChainId.set(null);
      this.balance.set('0.0000');
      this.isBalanceLoading.set(false);
      return;
    }

    const preliminaryChainId = expectedChainId || this.chainId() || Number(this.configuredChainId()) || null;
    if (preliminaryChainId && this.inFlightBalanceKey === `${currentAddress.toLowerCase()}:${preliminaryChainId}` && this.inFlightBalancePromise) {
      return this.inFlightBalancePromise;
    }

    const requestId = ++this.balanceRequestSeq;
    const run = async (): Promise<void> => {
      try {
        const walletProvider = this.modal?.getWalletProvider();
        if (walletProvider) {
          this.wrapProviderAutoAdd(walletProvider);
          this.bindProviderEvents(walletProvider);
        }

        const providerChainId = walletProvider ? await this.readProviderChainId(walletProvider) : null;
        if (requestId !== this.balanceRequestSeq || this.address() !== currentAddress) return;

        const fallbackChainId = expectedChainId || this.chainId() || Number(this.configuredChainId()) || null;
        const effectiveChainId = providerChainId ?? fallbackChainId;
        if (!effectiveChainId || effectiveChainId <= 0) return;

        this.inFlightBalanceKey = `${currentAddress.toLowerCase()}:${effectiveChainId}`;
        if (providerChainId !== null || this.chainId() === null) {
          this.checkAndUpdateNetworkState(effectiveChainId, false);
        }
        if (this.balanceChainId() !== effectiveChainId) {
          this.isBalanceLoading.set(true);
        }

        let balanceVal = await this.fetchBalanceForChain(currentAddress, effectiveChainId, walletProvider);
        if (requestId !== this.balanceRequestSeq || this.address() !== currentAddress) return;

        if (balanceVal === null) {
          await new Promise(r => setTimeout(r, 600));
          if (requestId !== this.balanceRequestSeq || this.address() !== currentAddress) return;
          balanceVal = await this.fetchBalanceForChain(currentAddress, effectiveChainId, walletProvider);
          if (requestId !== this.balanceRequestSeq || this.address() !== currentAddress) return;
        }

        const currentActiveChain = this.chainId();
        if (currentActiveChain !== null && currentActiveChain !== effectiveChainId) return;

        if (balanceVal !== null) {
          this.balance.set(parseFloat(formatEther(balanceVal)).toFixed(4));
          this.balanceChainId.set(effectiveChainId);
          this.chainSymbol.set(this.getChainSymbol(effectiveChainId));
        } else if (this.balanceChainId() !== effectiveChainId) {
          this.balance.set('--');
          this.chainSymbol.set(this.getChainSymbol(effectiveChainId));
        }
        this.isBalanceLoading.set(false);
      } catch (error) {
        console.error('[Web3] Error updating balance or network:', error);
        if (requestId === this.balanceRequestSeq) {
          if (this.balanceChainId() !== this.chainId()) this.balance.set('--');
          this.isBalanceLoading.set(false);
        }
      } finally {
        if (requestId === this.balanceRequestSeq) {
          this.inFlightBalanceKey = null;
          this.inFlightBalancePromise = null;
        }
      }
    };

    const promise = run();
    if (preliminaryChainId) {
      this.inFlightBalanceKey = `${currentAddress.toLowerCase()}:${preliminaryChainId}`;
    }
    this.inFlightBalancePromise = promise;
    return promise;
  }

  public async connect(): Promise<void> {
    if (!this.isEnabled) return;
    if (this.isConnected() && this.address()) {
      this.closeConnectModalIfOpen();
      return;
    }
    try {
      await this.modal.open();
    } catch (error: any) {
      console.error('[Web3] Wallet connection error:', error);
      if (error?.message?.includes('declined') || error?.message?.includes('active')) {
        try {
          await this.modal.disconnect();
          await this.modal.open();
        } catch {}
      }
    }
  }

  public async openNetworkModal(): Promise<void> {
    if (!this.isEnabled) return;
    try { await this.modal.open({ view: 'Networks' }); } catch (e) { console.error('[Web3] Error opening network modal:', e); }
  }

  public async openAccountModal(): Promise<void> {
    if (!this.isEnabled) return;
    try { await this.modal.open({ view: 'Account' }); } catch (e) { console.error('[Web3] Error opening account modal:', e); }
  }

  public async disconnect(): Promise<void> {
    if (!this.isEnabled) return;
    try {
      if (this.sessionRestoreTimeout) {
        clearTimeout(this.sessionRestoreTimeout);
        this.sessionRestoreTimeout = null;
      }
      const wasConnected = this.hasConfirmedConnectionInCurrentSession || this.isConnected();
      this.hasConfirmedConnectionInCurrentSession = false;
      this.clearConnectionState(wasConnected);
      await this.modal?.disconnect();
    } catch (error) {
      console.error('[Web3] Wallet disconnect error:', error);
    }
  }

  private async clearWalletConnectStorage(): Promise<void> {
    if (typeof window === 'undefined' || typeof localStorage === 'undefined') return;
    try {
      const keysToRemove: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key && (key.startsWith('wc@2') || key.startsWith('@w3m') || key.startsWith('@appkit'))) {
          if (key.includes('proposal') || key.includes('request') || key.includes('pending')) {
            keysToRemove.push(key);
          }
        }
      }
      keysToRemove.forEach(k => localStorage.removeItem(k));
    } catch {}
  }

  public async addNetworkToWallet(chainId: number | string, provider?: any): Promise<boolean> {
    const walletProvider: any = provider || this.modal?.getWalletProvider() || (typeof window !== 'undefined' ? (window as any).ethereum : null);
    if (!walletProvider?.request) return false;

    const idNum = Number(chainId);
    const idStr = idNum.toString();
    const chainInfo = this.POPULAR_CHAINS.find(c => c.chainId === idStr);
    if (!chainInfo) return false;

    const allUrls = getAllRpcUrls(idStr);
    try {
      await walletProvider.request({
        method: 'wallet_addEthereumChain',
        params: [{
          chainId: '0x' + idNum.toString(16),
          chainName: chainInfo.name,
          nativeCurrency: this.getChainNativeCurrency(idNum),
          rpcUrls: allUrls.length > 0 ? allUrls : [chainInfo.rpcUrl],
          blockExplorerUrls: [chainInfo.explorerUrl]
        }]
      });
      return true;
    } catch (e) {
      console.warn('[Web3] Failed to add network to wallet:', e);
      return false;
    }
  }

  public syncDefaultChainToProvider(chainId: number | string): void {
    const walletProvider: any = this.modal?.getWalletProvider() || (typeof window !== 'undefined' ? (window as any).ethereum : null);
    if (!walletProvider) return;
    const idNum = Number(chainId);
    if (!idNum || typeof walletProvider.setDefaultChain !== 'function') return;
    try {
      walletProvider.setDefaultChain(`eip155:${idNum}`);
      walletProvider.setDefaultChain(idNum.toString());
    } catch {}
  }

  public formatWeb3Error(err: any, context: 'tx' | 'sign' = 'tx'): string {
    if (!err) {
      return context === 'sign' ? 'Ký tin nhắn thất bại.' : 'Giao dịch thất bại.';
    }

    const errStr = (typeof err === 'string' ? err : (err?.message || err?.reason || JSON.stringify(err))).toLowerCase();

    if (
      err?.code === 4001 ||
      err?.code === 'ACTION_REJECTED' ||
      errStr.includes('user rejected') ||
      errStr.includes('user cancelled') ||
      errStr.includes('user denied') ||
      errStr.includes('transaction rejected')
    ) {
      return context === 'sign'
        ? 'Bạn đã hủy yêu cầu ký tin nhắn trên ví.'
        : 'Bạn đã hủy yêu cầu giao dịch trên ví.';
    }

    if (
      err?.code === 5300 ||
      errStr.includes('5300') ||
      errStr.includes('invalid session properties') ||
      errStr.includes('session properties requested') ||
      errStr.includes('unsupported namespace')
    ) {
      return 'Phiên kết nối ví chưa đồng bộ mạng lưới. Vui lòng kết nối lại ví.';
    }

    if (
      err?.code === 'INSUFFICIENT_FUNDS' ||
      errStr.includes('insufficient funds') ||
      errStr.includes('exceeds balance')
    ) {
      return 'Số dư không đủ để thanh toán giá trị và phí gas.';
    }

    if (
      err?.code === 4100 ||
      err?.info?.error?.code === 4100 ||
      errStr.includes('not been authorized') ||
      errStr.includes('unauthorized')
    ) {
      return 'Tài khoản ví chưa được cấp quyền hoặc ví đang bị khóa. Vui lòng mở khóa ví và kết nối lại.';
    }

    if (err?.code === 5201 || errStr.includes('unknown method')) {
      return 'Ví hiện tại không hỗ trợ mạng hoặc phương thức yêu cầu.';
    }

    if (errStr.includes('could not coalesce error')) {
      const msgMatch = err?.message?.match(/"message"\s*:\s*"([^"]+)"/);
      if (msgMatch?.[1]) {
        const innerMsg = msgMatch[1];
        if (innerMsg.toLowerCase().includes('invalid session properties')) {
          return 'Phiên kết nối ví chưa đồng bộ mạng lưới. Vui lòng kết nối lại ví.';
        }
        if (innerMsg.toLowerCase().includes('unknown method')) {
          return 'Ví hiện tại không hỗ trợ mạng hoặc phương thức yêu cầu.';
        }
        return innerMsg;
      }
    }

    return err?.reason || err?.shortMessage || err?.message || 'Giao dịch thất bại.';
  }

  public async switchNetwork(chainId: number): Promise<void> {
    if (!this.isEnabled) return;
    const chainIdStr = chainId.toString();

    if (this.isConnected()) {
      this.isSwitchingNetwork = true;
      try {
        const hexChainId = '0x' + Number(chainId).toString(16);
        const walletProvider: any = this.modal?.getWalletProvider() || (typeof window !== 'undefined' ? (window as any).ethereum : null);
        let switchSucceeded = false;

        if (walletProvider?.request) {
          this.wrapProviderAutoAdd(walletProvider);
          this.bindProviderEvents(walletProvider);
          try {
            await walletProvider.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: hexChainId }] });
            switchSucceeded = true;
          } catch (switchErr: any) {
            const isUnrecognized =
              switchErr?.code === 4902 || switchErr?.info?.error?.code === 4902 ||
              switchErr?.data?.originalError?.code === 4902 || switchErr?.cause?.code === 4902 ||
              switchErr?.message?.toLowerCase().includes('unrecognized') ||
              switchErr?.message?.toLowerCase().includes('try adding the chain') ||
              switchErr?.message?.toLowerCase().includes('wallet_addethereumchain');
            if (isUnrecognized && !walletProvider.__chainAutoAddWrapped) {
              const added = await this.addNetworkToWallet(chainId, walletProvider);
              if (added) {
                await walletProvider.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: hexChainId }] });
                switchSucceeded = true;
              }
            } else {
              throw switchErr;
            }
          }

          const verifiedChainId = await this.waitForProviderChain(walletProvider, chainId, 6000);
          if (verifiedChainId !== chainId) {
            if (verifiedChainId) {
              this.persistConfiguredChainId(verifiedChainId);
              this.checkAndUpdateNetworkState(verifiedChainId, false);
              await this.updateBalanceAndNetwork(verifiedChainId);
            }
            this.toastService.showToast('Không thể xác minh chuyển mạng trên ví.', 'warning');
            return;
          }
        }

        if (switchSucceeded || !walletProvider?.request) {
          this.persistConfiguredChainId(chainIdStr);
          this.syncDefaultChainToProvider(chainId);
          this.checkAndUpdateNetworkState(chainId, true);
          const network = this.supportedChains.find(c => Number(c.id) === chainId);
          if (network && this.modal) {
            try { await this.modal.switchNetwork(network as any); } catch {}
          }
          await this.updateBalanceAndNetwork(chainId);
        }
      } catch (error: any) {
        console.warn('[Web3] Error switching to chain:', chainId, error);
        const walletProvider: any = this.modal?.getWalletProvider() || (typeof window !== 'undefined' ? (window as any).ethereum : null);
        const actualChainId = await this.readProviderChainId(walletProvider);
        if (actualChainId) {
          this.persistConfiguredChainId(actualChainId);
          this.checkAndUpdateNetworkState(actualChainId, false);
          await this.updateBalanceAndNetwork(actualChainId);
        }
        this.toastService.showToast(this.formatWeb3Error(error), 'error');
      } finally {
        this.isSwitchingNetwork = false;
      }
    } else {
      this.persistConfiguredChainId(chainIdStr);
      this.syncDefaultChainToProvider(chainId);
      const network = this.supportedChains.find(c => Number(c.id) === chainId);
      if (network && this.modal) {
        try { await this.modal.switchNetwork(network as any); } catch {}
      }
      const popular = POPULAR_CHAINS.find(c => Number(c.chainId) === chainId);
      if (popular) {
        this.networkName.set(popular.name);
        this.chainSymbol.set(this.getChainSymbol(chainId));
        this.toastService.showToast(`Đã chọn mạng mong muốn: ${popular.name}`, 'success');
      }
    }
  }

  public async getWalletProviderWithRetry(maxWaitMs = 3000): Promise<any> {
    const startTime = Date.now();
    while (Date.now() - startTime < maxWaitMs) {
      let provider: any = null;
      if (this.modal) {
        try { provider = this.modal.getWalletProvider(); } catch {}
      }
      if (!provider && typeof window !== 'undefined' && (window as any).ethereum) {
        provider = (window as any).ethereum;
      }
      if (provider) return provider;
      await new Promise(r => setTimeout(r, 200));
    }
    return null;
  }

  public parseProviderChainId(value: unknown): number | null {
    if (typeof value === 'number') return Number.isFinite(value) ? value : null;
    if (typeof value !== 'string' || !value) return null;
    const parsed = value.toLowerCase().startsWith('0x') ? parseInt(value, 16) : Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }

  public async ensureProviderChain(provider: any, targetChainId: number): Promise<void> {
    if (!provider || typeof provider.request !== 'function') {
      throw new Error('Wallet provider does not support EIP-1193 requests');
    }
    this.wrapProviderAutoAdd(provider);
    this.bindProviderEvents(provider);

    const activeChainId = await this.readProviderChainId(provider);
    if (activeChainId !== null && activeChainId !== targetChainId) {
      const chainIdHex = '0x' + targetChainId.toString(16);
      try {
        await provider.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: chainIdHex }] });
      } catch (error: any) {
        const isNotAdded =
          error?.code === 4902 || error?.info?.error?.code === 4902 ||
          error?.data?.originalError?.code === 4902 || error?.cause?.code === 4902 ||
          error?.message?.toLowerCase().includes('unrecognized') ||
          error?.message?.toLowerCase().includes('try adding the chain') ||
          error?.message?.toLowerCase().includes('wallet_addethereumchain');
        if (!isNotAdded || provider.__chainAutoAddWrapped || !(await this.addNetworkToWallet(targetChainId, provider))) {
          throw error;
        }
        await provider.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: chainIdHex }] });
      }
    }

    const verifiedChainId = await this.waitForProviderChain(provider, targetChainId, 6000);
    if (verifiedChainId !== targetChainId) {
      throw new Error(`Wallet is on chain ${verifiedChainId ?? 'unknown'}, expected chain ${targetChainId}`);
    }
    this.persistConfiguredChainId(targetChainId);
    this.syncDefaultChainToProvider(targetChainId);
    this.checkAndUpdateNetworkState(targetChainId, false);
  }

  private isUnauthorizedError(err: any): boolean {
    const code = err?.code ?? err?.info?.error?.code ?? err?.data?.originalError?.code ?? err?.cause?.code;
    if (code === 4100) return true;
    const msg = (err?.message || err?.reason || '').toLowerCase();
    return msg.includes('not been authorized') || msg.includes('unauthorized');
  }

  private async reauthorizeWalletPermissions(provider: any): Promise<void> {
    if (!provider || typeof provider.request !== 'function') return;
    try {
      await provider.request({ method: 'wallet_requestPermissions', params: [{ eth_accounts: {} }] });
    } catch (permErr: any) {
      const code = permErr?.code ?? permErr?.info?.error?.code;
      const msg = (permErr?.message || '').toLowerCase();
      if (code === 4001 || code === 'ACTION_REJECTED' || msg.includes('user rejected') || msg.includes('user denied')) {
        throw permErr;
      }
    }
  }

  private async ensureAuthorizedAccount(provider: any, preferredAddress?: string | null): Promise<string> {
    if (!provider || typeof provider.request !== 'function') {
      if (preferredAddress) return preferredAddress;
      throw new Error('Ví chưa được kết nối.');
    }
    const pickAccount = (accounts: unknown): string | null => {
      if (!Array.isArray(accounts) || accounts.length === 0) return null;
      const valid = accounts.filter((a): a is string => typeof a === 'string' && a.length > 0);
      if (valid.length === 0) return null;
      if (preferredAddress) {
        const matched = valid.find(a => a.toLowerCase() === preferredAddress.toLowerCase());
        if (matched) return matched;
      }
      return valid[0];
    };
    try {
      const existing = await this.withTimeout<unknown>(provider.request({ method: 'eth_accounts' }), 3000);
      const matchedExisting = pickAccount(existing);
      if (matchedExisting && (!preferredAddress || matchedExisting.toLowerCase() === preferredAddress.toLowerCase())) {
        return matchedExisting;
      }
    } catch {}
    try {
      const requested = await provider.request({ method: 'eth_requestAccounts' });
      const authorized = pickAccount(requested);
      if (authorized) {
        if (authorized.toLowerCase() !== (this.address() || '').toLowerCase()) {
          this.address.set(authorized);
          if (typeof window !== 'undefined' && typeof localStorage !== 'undefined') {
            localStorage.setItem('ptt_web3_last_address', authorized);
          }
        }
        return authorized;
      }
    } catch (reqErr: any) {
      const code = reqErr?.code ?? reqErr?.info?.error?.code;
      const msg = (reqErr?.message || '').toLowerCase();
      if (code === 4001 || code === 'ACTION_REJECTED' || msg.includes('user rejected') || msg.includes('user denied')) {
        throw reqErr;
      }
      if (preferredAddress) return preferredAddress;
      throw reqErr;
    }
    if (preferredAddress) return preferredAddress;
    throw new Error('Ví chưa được kết nối.');
  }

  public async getSigner(targetChainIdParam?: number | string) {
    if (!this.isEnabled) throw new Error('Web3 đã bị tắt.');
    const walletProvider: any = await this.getWalletProviderWithRetry(3000);
    if (!walletProvider) {
      throw new Error('Ví chưa được kết nối.');
    }

    const targetChainId = Number(targetChainIdParam || this.configuredChainId() || this.chainId() || 56);
    this.syncDefaultChainToProvider(targetChainId);

    const authorizedAddress = await this.ensureAuthorizedAccount(walletProvider, this.address());
    const ethersProvider = new BrowserProvider(walletProvider as any, 'any');
    const originalSend = ethersProvider.send.bind(ethersProvider);

    ethersProvider.send = async (method: string, params: any[]) => {
      if ((method === 'eth_requestAccounts' || method === 'eth_accounts') && authorizedAddress) {
        return [authorizedAddress];
      }
      return await originalSend(method, params);
    };

    return await ethersProvider.getSigner(authorizedAddress || undefined);
  }

  public async signMessage(message: string | Uint8Array): Promise<string> {
    if (!this.isEnabled) throw new Error('Web3 đã bị tắt.');
    const userAddress = this.address();
    if (!this.isConnected() || !userAddress) {
      throw new Error('Ví chưa được kết nối.');
    }

    const walletProvider: any = await this.getWalletProviderWithRetry(3000);
    if (!walletProvider) {
      throw new Error('Ví chưa được kết nối.');
    }

    const activeChainId = (await this.readProviderChainId(walletProvider)) || this.chainId() || Number(this.configuredChainId()) || 56;
    this.syncDefaultChainToProvider(activeChainId);

    if (typeof walletProvider.request === 'function') {
      const authorizedAddress = await this.ensureAuthorizedAccount(walletProvider, userAddress);
      const hexMessage = message instanceof Uint8Array ? hexlify(message) : hexlify(toUtf8Bytes(message));
      try {
        const signature = await walletProvider.request({
          method: 'personal_sign',
          params: [hexMessage, authorizedAddress]
        });
        if (typeof signature === 'string' && signature.length > 0) return signature;
      } catch (signErr: any) {
        if (this.isUnauthorizedError(signErr)) {
          await this.reauthorizeWalletPermissions(walletProvider);
          const reauthorized = await walletProvider.request({ method: 'eth_requestAccounts' });
          const nextAccount = Array.isArray(reauthorized) && typeof reauthorized[0] === 'string'
            ? reauthorized[0]
            : authorizedAddress;
          if (nextAccount.toLowerCase() !== (this.address() || '').toLowerCase()) {
            this.address.set(nextAccount);
            if (typeof window !== 'undefined' && typeof localStorage !== 'undefined') {
              localStorage.setItem('ptt_web3_last_address', nextAccount);
            }
          }
          const retrySignature = await walletProvider.request({
            method: 'personal_sign',
            params: [hexMessage, nextAccount]
          });
          if (typeof retrySignature === 'string' && retrySignature.length > 0) return retrySignature;
        }
        throw signErr;
      }
    }

    const signer = await this.getSigner(activeChainId);
    return await signer.signMessage(message);
  }

  public async sendNativeTransaction(
    to: string,
    amountEth: string,
    targetChainId?: number,
    gasOverrides?: { gasPrice?: bigint | number | string; maxFeePerGas?: bigint | number | string; maxPriorityFeePerGas?: bigint | number | string }
  ): Promise<{ hash: string }> {
    const userAddress = this.address();
    if (!this.isConnected() || !userAddress) throw new Error('Ví chưa được kết nối.');
    if (!isAddress(to)) throw new Error('Invalid recipient address');

    const valBigInt = parseEther(amountEth);
    if (valBigInt <= BigInt(0)) throw new Error('Transfer amount must be greater than 0');

    const chainId = Number(targetChainId || this.configuredChainId() || this.chainId() || 56);
    const walletProvider = await this.getWalletProviderWithRetry(3000);
    if (!walletProvider) throw new Error('Wallet provider is not available');

    const authorizedAddress = await this.ensureAuthorizedAccount(walletProvider, userAddress);
    await this.ensureProviderChain(walletProvider, chainId);

    const txParams: any = {
      from: authorizedAddress,
      to,
      value: '0x' + valBigInt.toString(16),
      data: '0x'
    };

    if (chainId === 56 || chainId === 97) txParams.gas = '0x5208';
    if (gasOverrides?.gasPrice !== undefined && gasOverrides.gasPrice !== null) {
      txParams.gasPrice = '0x' + BigInt(gasOverrides.gasPrice).toString(16);
    } else if (gasOverrides?.maxFeePerGas !== undefined && gasOverrides.maxFeePerGas !== null) {
      txParams.maxFeePerGas = '0x' + BigInt(gasOverrides.maxFeePerGas).toString(16);
      if (gasOverrides.maxPriorityFeePerGas !== undefined && gasOverrides.maxPriorityFeePerGas !== null) {
        txParams.maxPriorityFeePerGas = '0x' + BigInt(gasOverrides.maxPriorityFeePerGas).toString(16);
      }
    }

    try {
      const txHash = await walletProvider.request({ method: 'eth_sendTransaction', params: [txParams] });
      return { hash: txHash };
    } catch (txErr: any) {
      if (this.isUnauthorizedError(txErr)) {
        await this.reauthorizeWalletPermissions(walletProvider);
        const reauthorized = await walletProvider.request({ method: 'eth_requestAccounts' });
        const nextAccount = Array.isArray(reauthorized) && typeof reauthorized[0] === 'string' ? reauthorized[0] : authorizedAddress;
        txParams.from = nextAccount;
        const retryHash = await walletProvider.request({ method: 'eth_sendTransaction', params: [txParams] });
        return { hash: retryHash };
      }
      throw txErr;
    }
  }

  public getReadonlyProvider(chainId?: number | string): JsonRpcProvider {
    const targetChainId = (chainId || this.configuredChainId() || environment.defaultChainId || '56').toString();
    const rpcUrls = getAllRpcUrls(targetChainId);
    const primaryUrl = rpcUrls[0] || 'https://bsc-rpc.publicnode.com';
    return new JsonRpcProvider(primaryUrl);
  }

  public getProvider(): BrowserProvider | JsonRpcProvider {
    if (!this.isEnabled) throw new Error('Web3 đã bị tắt.');
    const walletProvider = this.modal?.getWalletProvider();
    if (walletProvider) {
      return new BrowserProvider(walletProvider as any, 'any');
    }
    return this.getReadonlyProvider();
  }

  public async getGasOverrides(signer?: any, targetChainIdParam?: number | string): Promise<any> {
    const overrides: any = {};
    try {
      const targetChainId = Number(targetChainIdParam || this.configuredChainId() || this.chainId() || 56);
      const isBscChain = targetChainId === 56 || targetChainId === 97;
      let provider = signer?.provider;
      if (!provider) {
        provider = this.getReadonlyProvider(targetChainId);
      }

      const feeData = await this.withTimeout<any>(provider.getFeeData(), 3000);
      const speed = this.txSpeed();
      const multiplier = speed === 'fast' ? 1.5 : (speed === 'custom' ? this.gasMultiplier() : 1.0);
      const factor = BigInt(Math.round(multiplier * 100));
      const hundred = BigInt(100);
      const minBscGas = BigInt('3000000000');

      if (isBscChain) {
        overrides.type = 0;
        let baseGasPrice = feeData.gasPrice || minBscGas;
        if (targetChainId === 97 && baseGasPrice < minBscGas) baseGasPrice = minBscGas;
        overrides.gasPrice = (baseGasPrice * factor) / hundred;
        if (targetChainId === 97 && overrides.gasPrice < minBscGas) overrides.gasPrice = minBscGas;
        delete overrides.maxFeePerGas;
        delete overrides.maxPriorityFeePerGas;
      } else if (speed !== 'default') {
        if (feeData.maxFeePerGas) {
          overrides.maxFeePerGas = (feeData.maxFeePerGas * factor) / hundred;
          if (feeData.maxPriorityFeePerGas) {
            overrides.maxPriorityFeePerGas = (feeData.maxPriorityFeePerGas * factor) / hundred;
          }
          delete overrides.gasPrice;
        } else if (feeData.gasPrice) {
          overrides.gasPrice = (feeData.gasPrice * factor) / hundred;
          delete overrides.maxFeePerGas;
          delete overrides.maxPriorityFeePerGas;
        }
      }
    } catch (err) {
      console.warn('[Web3] Unable to fetch fee data for gas overrides:', err);
    }
    return overrides;
  }

  public async executeContractTx(
    txPromiseOrFn: Promise<any> | ((overrides: any) => Promise<any>),
    options?: ExecuteTxOptions
  ): Promise<any> {
    try {
      const targetChainId = options?.chainId ? Number(options.chainId) : (this.configuredChainId() ? Number(this.configuredChainId()) : null);
      if (targetChainId && this.isConnected()) {
        this.syncDefaultChainToProvider(targetChainId);
        const walletProvider = await this.getWalletProviderWithRetry(3000);
        if (!walletProvider) {
          throw new Error('Ví chưa được kết nối.');
        }
        await this.ensureProviderChain(walletProvider, targetChainId);
      }

      const txPromise = typeof txPromiseOrFn === 'function'
        ? txPromiseOrFn(await this.getGasOverrides(undefined, targetChainId || undefined))
        : txPromiseOrFn;

      const tx = await txPromise;
      const txHash = tx?.hash || (typeof tx === 'string' ? tx : null);

      if (txHash && !options?.skipSuccessModal) {
        this.modalService.showTransactionSuccess({
          txHash,
          title: options?.title || 'Giao dịch đã được gửi',
          subtitle: options?.subtitle || 'Giao dịch của bạn đang được xác nhận trên blockchain.',
          amount: options?.amount,
          symbol: options?.symbol || this.chainSymbol() || 'BNB',
          toAddress: options?.toAddress || undefined,
          confirmText: options?.confirmText,
          chainId: targetChainId || this.chainId(),
          networkName: options?.networkName || this.networkName(),
        });
      }

      const handleReceipt = async (receipt: any) => {
        if (!receipt) return;
        await this.updateBalanceAndNetwork(targetChainId || undefined);
        if (receipt.status === 1) {
          this.toastService.showToast('Giao dịch đã được xác nhận trên blockchain!', 'success');
          options?.onSuccess?.(receipt);
        } else if (receipt.status === 0) {
          const revertErr = new Error('Transaction reverted on-chain');
          this.toastService.showToast('Giao dịch thất bại: ' + revertErr.message, 'error');
          options?.onError?.(revertErr);
        }
      };

      if (tx && typeof tx.wait === 'function') {
        tx.wait().then(handleReceipt).catch((waitErr: any) => {
          console.warn('[Web3] Error background waiting for tx receipt:', waitErr);
        });
      } else if (txHash) {
        const provider = this.getReadonlyProvider(targetChainId || undefined);
        provider.waitForTransaction(txHash).then(handleReceipt).catch((waitErr: any) => {
          console.warn('[Web3] Error background waiting for tx receipt by hash:', waitErr);
        });
      }

      return tx;
    } catch (err: any) {
      console.error('[Web3] Error executing contract transaction:', err);
      if (!options?.skipErrorToast) {
        this.toastService.showToast(this.formatWeb3Error(err, 'tx'), 'error');
      }
      options?.onError?.(err);
      throw err;
    }
  }
}
