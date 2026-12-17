import {x} from '../../dist/main.mjs';

const [persist, exit] = process.argv.slice(2);
const options = {
  nodeOptions: {stdio: ['ignore', process.stdout, 'inherit', 'ipc']}
};
if (persist === 'true') options.persist = true;
if (exit === 'caught') {
  process.once('SIGTERM', () => child.process.send('ping'));
}
const onDisconnect = `
  process.on('message', () => process.send('pong'));
  process.once('disconnect', () => process.stdout.write('continued'));
  process.send('ready');
`;
const child = x(process.execPath, ['-e', onDisconnect], options);

child.process.on('message', (message) => {
  if (message === 'pong') process.exit(31);
  if (exit === 'synthetic') {
    process.emit('SIGTERM');
    process.emit('SIGTERM', 'SIGTERM');
    child.process.send('ping');
  } else if (exit !== 'exit') {
    process.kill(process.pid, 'SIGTERM');
  } else {
    process.exit(0);
  }
});
