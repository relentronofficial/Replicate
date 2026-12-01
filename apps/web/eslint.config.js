import base from '@replicut/config/eslint';

export default [...base, { ignores: ['.next/**', 'next-env.d.ts'] }];
