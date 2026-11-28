import { Slot } from '@radix-ui/react-slot'
import { cva, type VariantProps } from 'class-variance-authority'
import type { ComponentProps } from 'react'
import { cn } from '@/lib/utils'

const buttonVariants = cva('inline-flex min-h-10 shrink-0 items-center justify-center gap-2 rounded-lg px-3.5 text-sm font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50 [&_svg]:size-4', {
  variants: {
    variant: {
      default: 'bg-primary text-primary-foreground hover:bg-(--accent-hover)',
      outline: 'border border-input bg-card text-foreground hover:bg-secondary',
      ghost: 'text-foreground hover:bg-secondary',
      destructive: 'bg-(--error-fill) text-white hover:bg-[#8f1d35]',
      success: 'bg-(--success-fill) text-white hover:bg-[#0e593d]',
      warning: 'bg-(--warning-fill) text-white hover:bg-[#744407]',
      secondary: 'bg-secondary text-foreground hover:bg-(--neutral-hover)',
    },
  },
  defaultVariants: { variant: 'default' },
})

export function Button({ className, variant, asChild, type = 'button', ...props }: ComponentProps<'button'> & VariantProps<typeof buttonVariants> & { asChild?: boolean }) {
  const Component = asChild ? Slot : 'button'
  return <Component data-slot="button" type={type} className={cn(buttonVariants({ variant, className }))} {...props} />
}
