import { isViewingAs } from './view-as-context';
import { viewAsReadOnly } from './view-as.http';

type Rule = (value: unknown, target: object) => unknown;
type Callable = (...args: unknown[]) => unknown;

export const VIEW_AS_READ_ONLY_RPCS: ReadonlySet<string> = new Set([
  'session_is_active',
  'view_as_session',
  'bio_ai_usage',
  'instructor_student_signatures',
  'instructor_student_people',
  'club_waiver_signatures',
  'customer_latest_signatures',
  'payroll_unsettled_class_ids',
]);

const refuse = (): never => {
  throw viewAsReadOnly();
};

function call(wrap?: (result: unknown) => unknown): Rule {
  return (value, target) =>
    (...args: unknown[]): unknown => {
      const result = Reflect.apply(value as Callable, target, args);
      return wrap ? wrap(result) : result;
    };
}

function guarded(target: object, rules: Record<string, Rule>): object {
  return new Proxy(target, {
    get(t, prop) {
      const value: unknown = Reflect.get(t, prop, t);
      const rule =
        typeof prop === 'string' && Object.hasOwn(rules, prop)
          ? rules[prop]
          : undefined;
      if (rule) {
        return rule(value, t);
      }
      if (typeof value === 'function') {
        return refuse;
      }
      if (value !== null && typeof value === 'object') {
        return guarded(value, {});
      }
      return value;
    },
  });
}

const rpc: Rule =
  (value, target) =>
  (name: unknown, ...args: unknown[]): unknown =>
    typeof name === 'string' && VIEW_AS_READ_ONLY_RPCS.has(name)
      ? Reflect.apply(value as Callable, target, [name, ...args])
      : refuse();

const queryBuilder = (builder: unknown) =>
  guarded(builder as object, { select: call() });

const clientRules: Record<string, Rule> = {
  from: call(queryBuilder),
  rpc,
  schema: call((client) =>
    guarded(client as object, { from: call(queryBuilder) }),
  ),
  storage: (storage) =>
    guarded(storage as object, {
      from: call((bucket) =>
        guarded(bucket as object, {
          getPublicUrl: call(),
          createSignedUrl: call(),
          createSignedUrls: call(),
          download: call(),
          list: call(),
          exists: call(),
          info: call(),
        }),
      ),
    }),
  auth: (auth) =>
    guarded(auth as object, {
      admin: (admin) =>
        guarded(admin as object, {
          getUserById: call(),
          listUsers: call(),
        }),
    }),
};

export function readOnlyWhileViewingAs<T extends object>(client: T): T {
  return new Proxy(client, {
    get(target, prop, receiver) {
      if (!isViewingAs()) {
        return Reflect.get(target, prop, receiver) as unknown;
      }
      return Reflect.get(guarded(target, clientRules), prop) as unknown;
    },
  });
}
