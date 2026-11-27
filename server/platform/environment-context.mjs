const VARIABLE_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
export const USERNAME_VARIABLE = 'AUTOTEST_USERNAME';
export const PASSWORD_VARIABLE = 'AUTOTEST_PASSWORD';

function validValue(value) {
  return value === null
    || typeof value === 'string'
    || typeof value === 'boolean'
    || (typeof value === 'number' && Number.isFinite(value));
}

export function environmentVariablesObject(environment = {}) {
  let variables = environment.variables;
  if (variables === undefined) {
    try {
      variables = JSON.parse(environment.variables_json || '[]');
    } catch {
      variables = [];
    }
  }

  const result = Object.create(null);
  for (const item of Array.isArray(variables) ? variables : []) {
    const key = typeof item?.key === 'string' ? item.key.trim() : '';
    if (!VARIABLE_KEY_PATTERN.test(key) || DANGEROUS_KEYS.has(key) || !validValue(item?.value)) continue;
    result[key] = item.value;
  }
  // Legacy columns can still contain values if a malformed variable list prevented migration.
  if (!Object.hasOwn(result, USERNAME_VARIABLE) && environment.username) result[USERNAME_VARIABLE] = environment.username;
  if (!Object.hasOwn(result, PASSWORD_VARIABLE) && environment.password) result[PASSWORD_VARIABLE] = environment.password;
  return { ...result };
}

export function environmentExecutionContext(environment) {
  const variables = environmentVariablesObject(environment);
  return {
    variables,
    username: String(variables[USERNAME_VARIABLE] ?? ''),
    password: String(variables[PASSWORD_VARIABLE] ?? '')
  };
}
