import { forwardRef, type ButtonHTMLAttributes } from 'react';
import { cn } from './cn';

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger';
type Size = 'xs' | 'sm' | 'md' | 'lg';

const VARIANTS: Record<Variant, string> = {
  primary: 'bg-brand-gradient text-on-brand shadow-card hover:brightness-110 active:brightness-95 disabled:opacity-60',
  secondary:
    'border border-brand-500 bg-transparent text-brand-800 hover:bg-brand-100 active:bg-brand-200 disabled:opacity-60',
  ghost: 'text-brand-800 hover:bg-brand-100 active:bg-brand-200 disabled:opacity-60',
  danger: 'bg-danger text-on-danger hover:brightness-110 active:brightness-95 disabled:opacity-60',
};
const SIZES: Record<Size, string> = {
  xs: 'min-h-10 px-2.5 text-sm sm:px-3',
  sm: 'min-h-11 px-3 text-sm',
  md: 'min-h-11 px-4 text-base',
  lg: 'min-h-12 px-6 text-lg',
};

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: Size;
}

/** Minimum 44px touch target at the default size. */
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'primary', size = 'md', className, type = 'button', ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      className={cn(
        'inline-flex max-w-full items-center justify-center gap-2 rounded-full text-center font-semibold transition disabled:cursor-not-allowed',
        VARIANTS[variant],
        SIZES[size],
        className,
      )}
      {...rest}
    />
  );
});
