import React, { useCallback, useEffect, useRef } from 'react'
import { cn } from '@/lib/utils'

interface AnimatedProps extends React.HTMLAttributes<HTMLDivElement> {
  name: string
  delayMs?: number
  durationMs?: number
  speed?: 'faster' | 'fast' | 'slow' | 'slower'
  infinite?: boolean
  repeat?: 1 | 2 | 3
  active?: boolean
  children: React.ReactNode
}

/**
 * Helper gọi lại hiệu ứng Animate.css theo tên class, tự gỡ class sau animationend
 * để có thể replay khi cần — hoàn toàn không làm trễ hay chặn logic nghiệp vụ.
 */
export function useAnimate(
  ref: React.RefObject<HTMLElement | null>,
  name: string,
  trigger?: unknown
) {
  useEffect(() => {
    const el = ref.current
    if (!el || !name) return
    const cls = `animate__${name}`
    el.classList.remove('animate__animated', cls)
    // Force reflow nhẹ để có thể replay animation
    void el.offsetWidth
    el.classList.add('animate__animated', cls)
    const onEnd = () => {
      el.classList.remove('animate__animated', cls)
    }
    el.addEventListener('animationend', onEnd, { once: true })
    return () => {
      el.removeEventListener('animationend', onEnd)
    }
  }, [ref, name, trigger])
}

export const Animated: React.FC<AnimatedProps> = ({
  name,
  delayMs,
  durationMs,
  speed,
  infinite = false,
  repeat,
  active = true,
  className,
  style,
  children,
  onAnimationEnd,
  ...rest
}) => {
  const localRef = useRef<HTMLDivElement>(null)

  const handleEnd = useCallback(
    (e: React.AnimationEvent<HTMLDivElement>) => {
      if (!infinite && localRef.current) {
        localRef.current.classList.remove('animate__animated', `animate__${name}`)
      }
      onAnimationEnd?.(e)
    },
    [infinite, name, onAnimationEnd]
  )

  const animStyle: React.CSSProperties = {
    ...(delayMs !== undefined
      ? ({ '--animate-delay': `${delayMs}ms`, animationDelay: `${delayMs}ms` } as React.CSSProperties)
      : {}),
    ...(durationMs !== undefined ? ({ '--animate-duration': `${durationMs}ms` } as React.CSSProperties) : {}),
    ...style,
  }

  return (
    <div
      ref={localRef}
      style={animStyle}
      onAnimationEnd={handleEnd}
      className={cn(
        active && 'animate__animated',
        active && `animate__${name}`,
        active && speed && `animate__${speed}`,
        active && infinite && 'animate__infinite',
        active && repeat && `animate__repeat-${repeat}`,
        className
      )}
      {...rest}
    >
      {children}
    </div>
  )
}
