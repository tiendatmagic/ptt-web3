export interface ChainConfig {
  name: string;
  chainId: string;
  rpcUrl: string;
  explorerUrl: string;
  color: string;
  nativeSymbol?: string;
}

export const POPULAR_CHAINS: ChainConfig[] = [
  { name: 'BNB Smart Chain', chainId: '56', rpcUrl: 'https://bsc-rpc.publicnode.com', explorerUrl: 'https://bscscan.com', color: '#F3BA2F', nativeSymbol: 'BNB' },
  { name: 'BSC Testnet', chainId: '97', rpcUrl: 'https://bsc-testnet-rpc.publicnode.com', explorerUrl: 'https://testnet.bscscan.com', color: '#e6a817', nativeSymbol: 'tBNB' },
];

export function getExplorerApiUrl(chainId: string | number): string | null {
  const id = chainId.toString().trim();
  switch (id) {
    case '56': return 'https://api.bscscan.com/api';
    case '97': return 'https://api-testnet.bscscan.com/api';
    default: return null;
  }
}

export function getBackupRpcUrls(chainId: string | number): string[] {
  const id = chainId.toString().trim();
  switch (id) {
    case '97': return [
      'https://bsc-testnet.drpc.org',
      'https://bsc-testnet.rpc.sentio.xyz',
      'https://data-seed-prebsc-1-s1.binance.org:8545'
    ];
    case '56': return [
      'https://bsc-dataseed.binance.org',
      'https://bsc-dataseed1.defibit.io',
      'https://1rpc.io/bnb'
    ];
    default: return [];
  }
}

export function getAllRpcUrls(chainId: string | number): string[] {
  const id = chainId.toString().trim();
  const popular = POPULAR_CHAINS.find(c => c.chainId === id);
  const primary = popular ? [popular.rpcUrl] : [];
  const backups = getBackupRpcUrls(id);
  return Array.from(new Set([...primary, ...backups]));
}

export function getExplorerTxUrl(chainId: string | number | null | undefined, txHash: string): string {
  if (!txHash) return '';
  const id = (chainId || '56').toString().trim();
  const chain = POPULAR_CHAINS.find(c => c.chainId === id);
  const base = chain ? chain.explorerUrl : 'https://bscscan.com';
  return base + '/tx/' + txHash;
}

export function getExplorerName(chainId: string | number | null | undefined): string {
  const id = (chainId || '56').toString().trim();
  switch (id) {
    case '56': return 'BscScan';
    case '97': return 'BscScan Testnet';
    default: return 'Block Explorer';
  }
}
