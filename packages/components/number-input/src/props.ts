import type { UserDefinedContext } from './types'
import { createProps } from '@destyler/types'
import { createSplitProps } from '@destyler/utils'

export const props = createProps<UserDefinedContext>()([
  'allowMouseWheel',
  'allowOverflow',
  'clampValueOnBlur',
  'dir',
  'defaultValue',
  'disabled',
  'focusInputOnChange',
  'form',
  'formatOptions',
  'getRootNode',
  'id',
  'ids',
  'inputMode',
  'invalid',
  'locale',
  'max',
  'min',
  'name',
  'onFocusChange',
  'onValueChange',
  'onValueInvalid',
  'pattern',
  'required',
  'readOnly',
  'spinDelay',
  'spinInterval',
  'spinOnPress',
  'step',
  'stopSpinOnPointerLeave',
  'translations',
  'value',
])
export const splitProps = createSplitProps<Partial<UserDefinedContext>>(props)
