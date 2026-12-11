const version = process.versions.node
const [major, minor] = version.split('.').map(Number)
console.log('Node ' + version)
if (major < 22 || (major === 22 && minor < 13)) {
  console.log('install Node LTS')
  process.exitCode = 1
}
