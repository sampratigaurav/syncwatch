import { ArrowUpRight, Coffee, Heart } from 'lucide-react';
import './coffee-support.css';

const SUPPORT_URL = 'https://buymeacoffee.com/sampratigaurav';

export function CoffeeSupportButton({ variant = 'header', onClick }: {
  variant?: 'header' | 'menu' | 'ticket';
  onClick?: () => void;
}) {
  return (
    <a
      href={SUPPORT_URL}
      target="_blank"
      rel="noopener noreferrer"
      aria-label="Buy me a coffee (opens in a new tab)"
      className={`coffee-support coffee-support--${variant}`}
      onClick={onClick}
    >
      <span className="coffee-support__art" aria-hidden="true">
        <Coffee className="coffee-support__cup" size={20} strokeWidth={2.2} />
        <Heart className="coffee-support__heart" size={12} fill="currentColor" strokeWidth={0} />
        <i className="coffee-support__spark coffee-support__spark--one" />
        <i className="coffee-support__spark coffee-support__spark--two" />
      </span>
      <span className="coffee-support__label">Buy me a coffee</span>
      {variant !== 'header' && <ArrowUpRight className="coffee-support__arrow" size={16} aria-hidden="true" />}
    </a>
  );
}
