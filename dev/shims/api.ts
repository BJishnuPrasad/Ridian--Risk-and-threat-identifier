import { site } from './state';

const product = { requestJira: (path: string) => site.jira(path) };
export const assumeTrustedRoute = (path: string) => path;
export default { fetch: (url: string) => site.bitbucket(url), asUser: () => product, asApp: () => product };
