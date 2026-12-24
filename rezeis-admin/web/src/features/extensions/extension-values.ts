import type { Detail, Settings } from './extensions-api'

export function fixScope(target: NonNullable<Detail['current']['ui']['hotfix']>['target']) {
  if (target === 'transactions.search') return 'transactionScope'
  if (target === 'users.csv') return 'csvScope'
  if (target === 'users.search') return 'fixScope'
  return 'listScope'
}

export const localizedKeys = ['title', 'pageTitle', 'pageMessage'] as const
export const validText = (text: string, limit: number) => !!text.trim() && Array.from(text).length <= limit

export function validValues(values: Settings['values']) {
  if (!values) return true
  return (values.goal === undefined || (Number.isInteger(values.goal) && values.goal >= 1 && values.goal <= 1_000_000)) &&
    (values.pageCode === undefined || /^[A-Za-z0-9][A-Za-z0-9_-]{0,47}$/.test(values.pageCode)) &&
    localizedKeys.every(key => !values[key] || Object.values(values[key]).every(value =>
      validText(value, key === 'pageMessage' ? 400 : 64)))
}
