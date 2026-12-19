import { cleanup, render, screen, fireEvent } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { CoffeeSupportButton } from '../components/layout/CoffeeSupportButton';

afterEach(cleanup);
it.each(['header', 'menu', 'ticket'] as const)('links the %s button to the creator support page', (variant) => {
  render(<CoffeeSupportButton variant={variant} />);
  const link = screen.getByRole('link', { name: /buy me a coffee/i });
  expect(link).toHaveAttribute('href', 'https://buymeacoffee.com/sampratigaurav');
  expect(link).toHaveAttribute('target', '_blank');
  expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  expect(link).toHaveClass(`coffee-support--${variant}`);
});
it('can close the mobile navigation when activated', () => {
  const onClick = vi.fn();
  render(<CoffeeSupportButton variant="menu" onClick={onClick} />);
  const link = screen.getByRole('link', { name: /buy me a coffee/i });
  link.addEventListener('click', event => event.preventDefault());
  fireEvent.click(link);
  expect(onClick).toHaveBeenCalledOnce();
});
