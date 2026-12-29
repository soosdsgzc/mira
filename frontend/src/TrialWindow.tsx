import { lazy, Suspense, type ComponentProps } from 'react'
import { Modal } from './ui'

const Workspace = lazy(() => import('./Trial').then(({ Trial }) => ({ default: Trial })))

export function Trial(props: ComponentProps<typeof Workspace>) {
  return (
    <Suspense
      fallback={
        <Modal title="本机试拍" close={props.close}>
          <p role="status">正在准备试拍画面…</p>
        </Modal>
      }
    >
      <Workspace {...props} />
    </Suspense>
  )
}
