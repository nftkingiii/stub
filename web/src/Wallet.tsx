import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Address } from 'viem';
import { EXPLORER, type BrowserWallet } from './chain';
import { short, type Company } from './company';
import { Seal } from './Sheet';
import { copy, copyLink, Icon } from './ui';

/** A glass button with a short list under it. Closes on Escape, on a choice, or on a click elsewhere. */
function Menu({ label, face, className = '', children }: { label: string; face: ReactNode; className?: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => box.current?.contains(e.target as Node) || setOpen(false);
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setOpen(false);
      button.current?.focus();
    };
    addEventListener('pointerdown', away);
    addEventListener('focusin', away);
    addEventListener('keydown', key);
    return () => {
      removeEventListener('pointerdown', away);
      removeEventListener('focusin', away);
      removeEventListener('keydown', key);
    };
  }, [open]);
  return (
    <div className={`wallet ${className}`} ref={box}>
      <button ref={button} className="wallet-open" aria-expanded={open} aria-label={label} onClick={() => setOpen(!open)}>
        {face}
        <Icon name="down" />
      </button>
      {open && (
        <div className="wallet-list" onClick={() => setOpen(false)}>
          {children}
        </div>
      )}
    </div>
  );
}

export function WalletMenu({ address, onDisconnect }: { address: Address; onDisconnect: () => void }) {
  return (
    <Menu
      label={`Wallet ${short(address)}`}
      face={
        <>
          <Seal seed={address} size={28} />
          {short(address)}
        </>
      }
    >
      <button onClick={() => copy(address, 'Address copied')}>
        <Icon name="copy" />
        Copy address
      </button>
      <button className="leave" onClick={onDisconnect}>
        <Icon name="leave" />
        Disconnect
      </button>
    </Menu>
  );
}

export function CompanyMenu({ company }: { company: Company }) {
  return (
    <Menu
      className="company-menu"
      label={`Company ${company.name}`}
      face={
        <>
          <span className="company-mark">
            <Icon name="switch" />
          </span>
          <span className="company-name">{company.name}</span>
        </>
      }
    >
      <button onClick={() => copyLink('Link copied. Send it to a holder or buyer')}>
        <Icon name="link" />
        <span>
          Copy link
          <small>For holders and buyers</small>
        </span>
      </button>
      <button onClick={() => copy(company.address, 'Contract address copied')}>
        <Icon name="copy" />
        <span>
          Copy address
          <small>Contract {short(company.address)}</small>
        </span>
      </button>
      {EXPLORER && (
        <a href={`${EXPLORER}/address/${company.address}`} target="_blank" rel="noreferrer">
          <Icon name="search" />
          <span>
            View on BscScan
            <small>Public record, amounts sealed</small>
          </span>
        </a>
      )}
    </Menu>
  );
}

export function WalletPicker({ wallets, onPick, onClose }: { wallets: BrowserWallet[]; onPick: (w: BrowserWallet) => void; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => ref.current?.showModal(), []);
  return (
    <dialog ref={ref} className="picker" aria-label="Choose a wallet" onClose={onClose} onClick={(e) => e.target === ref.current && onClose()}>
      <div className="drawer">
        <header>
          <h2>Choose a wallet</h2>
          <button className="quiet icon-only" onClick={onClose} aria-label="Close">
            <Icon name="close" />
          </button>
        </header>
        <ul>
          {wallets.map((w) => (
            <li key={w.id}>
              <button onClick={() => onPick(w)}>
                {w.icon?.startsWith('data:image/') && <img src={w.icon} alt="" />}
                {w.name}
              </button>
            </li>
          ))}
        </ul>
      </div>
    </dialog>
  );
}
