/** How the extension reaches Permit: the API key, the PDP URL and logging. */
export interface IPermitConfig {
  token: string;
  pdp: string;
  debug?: boolean;
  apiUrl?: string;
  throwOnError?: boolean;
}
