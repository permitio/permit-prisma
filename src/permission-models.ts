export type Attributes = Record<string, unknown>;

export type User = string | { key: string; attributes?: Attributes };

export type Action = string;

export type Resource =
  | string
  | {
      type: string;
      key?: string;
      tenant?: string;
      attributes?: Attributes;
    };

export type Context = Record<string, unknown>;
