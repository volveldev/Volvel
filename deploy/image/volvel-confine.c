// Starts a managed worker with what a worker never needs taken away, then runs it (#29). The
// worker host starts every worker through this program, so the worker and every script it runs
// inherit the same limits:
//
// - no new privileges (no set-user-ID program can raise them again);
// - socket() for IPv4, IPv6 and netlink's routing protocol alone: no unix socket, so a worker
//   cannot listen on, or connect to, an abstract unix socket, which has no owner check and is
//   shared by every user of the worker host's network; no vsock, which reaches the virtual
//   machine's host past the firewall; no packet socket. socketpair(), which Node uses for a
//   child's pipes, is still allowed;
// - no System V shared memory, message queue or semaphore, which every user of the worker host
//   shares;
// - no io_uring, which makes sockets without socket(), and no clone3, whose flags cannot be read;
// - none of the other calls Docker's default seccomp profile refuses and a worker never needs
//   (the table below, each with its reason): on Fly no profile runs, and this is the only one;
// - with Landlock ABI 6 or later, the abstract unix socket and signal scopes as well.
//
// `volvel-confine --check` applies the same limits to itself, tries a unix socket, System V
// memory, io_uring, a key and a namespace, and says what the
// kernel gave. The worker host runs it once at start and starts no worker if it fails.
// Built in the image's Dockerfile, statically, for the image's architecture.
#define _GNU_SOURCE
#include <errno.h>
#include <stddef.h>
#include <stdio.h>
#include <string.h>
#include <sys/ipc.h>
#include <sys/prctl.h>
#include <sys/shm.h>
#include <sys/socket.h>
#include <sched.h>
#include <signal.h>
#include <sys/syscall.h>
#include <linux/keyctl.h>
#include <linux/netlink.h>
#include <unistd.h>
#include <linux/audit.h>
#include <linux/filter.h>
#include <linux/landlock.h>
#include <linux/seccomp.h>

#ifndef LANDLOCK_CREATE_RULESET_VERSION
#define LANDLOCK_CREATE_RULESET_VERSION (1U << 0)
#endif
#define SCOPE_ABSTRACT_UNIX_SOCKET (1ULL << 0)
#define SCOPE_SIGNAL (1ULL << 1)

#if defined(__x86_64__)
#define ARCH AUDIT_ARCH_X86_64
#elif defined(__aarch64__)
#define ARCH AUDIT_ARCH_AARCH64
#else
#error "volvel-confine knows the system calls of x86_64 and aarch64 only"
#endif

/** A system call a worker never needs, the error it gets instead, and why. */
struct refused {
  long nr;
  int error;
  const char *why;
};

#define NO(call, error, why) {__NR_##call, error, why},
static const struct refused refused[] = {
// System V IPC: shared by every user of the worker host.
#ifdef __NR_shmget
  NO(shmget, EPERM, "System V shared memory is shared by every user")
  NO(shmat, EPERM, "System V shared memory")
  NO(shmctl, EPERM, "System V shared memory")
  NO(shmdt, EPERM, "System V shared memory")
  NO(msgget, EPERM, "System V message queues are shared by every user")
  NO(msgsnd, EPERM, "System V message queues")
  NO(msgrcv, EPERM, "System V message queues")
  NO(msgctl, EPERM, "System V message queues")
  NO(semget, EPERM, "System V semaphores are shared by every user")
  NO(semop, EPERM, "System V semaphores")
  NO(semtimedop, EPERM, "System V semaphores")
  NO(semctl, EPERM, "System V semaphores")
#endif
  // io_uring makes sockets, and more, without the system calls below: refused as missing, so
  // libuv falls back to its thread pool.
  NO(io_uring_setup, ENOSYS, "io_uring makes a unix socket without socket()")
  NO(io_uring_enter, ENOSYS, "io_uring")
  NO(io_uring_register, ENOSYS, "io_uring")
  // clone3 carries its flags in memory a filter cannot read: refused as missing, as Docker does,
  // and glibc falls back to clone, whose flags are checked below.
  NO(clone3, ENOSYS, "namespace flags cannot be checked")
  // The rest are what Docker's default profile refuses. On Fly no profile runs, so they are
  // refused here; Node uses none of them.
  NO(add_key, EPERM, "the user's keyring outlives its processes and is handed to the next tenant")
  NO(keyctl, EPERM, "the user's keyring")
  NO(request_key, EPERM, "the user's keyring")
  NO(bpf, EPERM, "kernel programs")
  NO(perf_event_open, EPERM, "reads other processes and the kernel")
  NO(userfaultfd, EPERM, "used to widen races in the kernel")
  NO(unshare, EPERM, "new namespaces")
  NO(setns, EPERM, "other namespaces")
  NO(mount, EPERM, "file systems")
  NO(umount2, EPERM, "file systems")
  NO(pivot_root, EPERM, "file systems")
  NO(chroot, EPERM, "file systems")
  NO(open_by_handle_at, EPERM, "opens files outside the paths a user may read")
  NO(name_to_handle_at, EPERM, "file handles")
  NO(kexec_load, EPERM, "another kernel")
#ifdef __NR_kexec_file_load
  NO(kexec_file_load, EPERM, "another kernel")
#endif
  NO(init_module, EPERM, "kernel modules")
  NO(finit_module, EPERM, "kernel modules")
  NO(delete_module, EPERM, "kernel modules")
  NO(ptrace, EPERM, "another process of the same user, such as the host's sweep")
  NO(process_vm_readv, EPERM, "another process's memory")
  NO(process_vm_writev, EPERM, "another process's memory")
  NO(pidfd_getfd, EPERM, "another process's files")
  NO(acct, EPERM, "the machine's accounting")
  NO(swapon, EPERM, "the machine's swap")
  NO(swapoff, EPERM, "the machine's swap")
  NO(syslog, EPERM, "the kernel's log")
  NO(reboot, EPERM, "the machine")
  NO(quotactl, EPERM, "file system quotas")
#ifdef __NR_lookup_dcookie
  NO(lookup_dcookie, EPERM, "kernel profiling")
#endif
  NO(fanotify_init, EPERM, "watches other users' files")
  NO(move_pages, EPERM, "memory placement")
  NO(mbind, EPERM, "memory placement")
  NO(set_mempolicy, EPERM, "memory placement")
  NO(get_mempolicy, EPERM, "memory placement")
#ifdef __NR_vm86
  NO(vm86, EPERM, "16-bit mode")
#endif
#ifdef __NR_vm86old
  NO(vm86old, EPERM, "16-bit mode")
#endif
#ifdef __NR_iopl
  NO(iopl, EPERM, "I/O ports")
#endif
#ifdef __NR_ioperm
  NO(ioperm, EPERM, "I/O ports")
#endif
  NO(settimeofday, EPERM, "the machine's clock")
  NO(clock_settime, EPERM, "the machine's clock")
  NO(adjtimex, EPERM, "the machine's clock")
  NO(clock_adjtime, EPERM, "the machine's clock")
};
#define REFUSED (sizeof refused / sizeof refused[0])

/** clone's flags that make a namespace: refused, as by Docker. */
#define NAMESPACE_FLAGS 0x7E020000U
/** personality() values Docker allows: Linux, Linux32, UNAME26 and both, and a query. */
static const unsigned personalities[] = {0x0, 0x8, 0x20000, 0x20008, 0xffffffff};
#define PERSONALITIES (sizeof personalities / sizeof personalities[0])

#define STMT(code, k) ((struct sock_filter)BPF_STMT(code, k))
#define JUMP(code, k, yes, no) ((struct sock_filter)BPF_JUMP(code, k, yes, no))
#define LOAD(field) STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, field))
#define RETURN(value) STMT(BPF_RET | BPF_K, value)
#define ERROR(error) RETURN(SECCOMP_RET_ERRNO | (error))

static struct sock_filter filter[16 + 2 * REFUSED + 6 + 4 + PERSONALITIES + 4];

/** Writes the filter from the table, and gives its length. */
static unsigned short build(void) {
  unsigned short n = 0;
  // A system call of another architecture (i386 on x86_64) kills the process.
  filter[n++] = LOAD(arch);
  filter[n++] = JUMP(BPF_JMP | BPF_JEQ | BPF_K, ARCH, 1, 0);
  filter[n++] = RETURN(SECCOMP_RET_KILL_PROCESS);
  filter[n++] = LOAD(nr);
#if defined(__x86_64__)
  // x32 system calls carry bit 30: none is allowed.
  filter[n++] = JUMP(BPF_JMP | BPF_JGE | BPF_K, 0x40000000, 0, 1);
  filter[n++] = ERROR(ENOSYS);
#endif
  for (unsigned i = 0; i < REFUSED; i++) {
    filter[n++] = JUMP(BPF_JMP | BPF_JEQ | BPF_K, refused[i].nr, 0, 1);
    filter[n++] = ERROR(refused[i].error);
  }
  // socket() makes only what a worker uses: IPv4 and IPv6, which the firewall sees, and netlink's
  // routing protocol, which getifaddrs() and os.networkInterfaces() read. Every other family is
  // refused: a unix socket can be abstract, which has no owner check and is shared by every user
  // of the worker host's network; vsock reaches the virtual machine's host (Firecracker, on Fly)
  // where the firewall does not see it; packet, alg and the rest a worker never needs.
  // socketpair() is allowed: Node's pipes to a child are made with it.
  filter[n++] = JUMP(BPF_JMP | BPF_JEQ | BPF_K, __NR_socket, 0, 8);
  filter[n++] = LOAD(args[0]);
  filter[n++] = JUMP(BPF_JMP | BPF_JEQ | BPF_K, AF_INET, 5, 0);
  filter[n++] = JUMP(BPF_JMP | BPF_JEQ | BPF_K, AF_INET6, 4, 0);
  filter[n++] = JUMP(BPF_JMP | BPF_JEQ | BPF_K, AF_NETLINK, 0, 2);
  filter[n++] = LOAD(args[2]);
  filter[n++] = JUMP(BPF_JMP | BPF_JEQ | BPF_K, NETLINK_ROUTE, 1, 0);
  filter[n++] = ERROR(EACCES);
  filter[n++] = RETURN(SECCOMP_RET_ALLOW);
  // clone() with a namespace flag is refused (its flags are its first argument on x86_64 and
  // aarch64).
  filter[n++] = JUMP(BPF_JMP | BPF_JEQ | BPF_K, __NR_clone, 0, 3);
  filter[n++] = LOAD(args[0]);
  filter[n++] = JUMP(BPF_JMP | BPF_JSET | BPF_K, NAMESPACE_FLAGS, 0, PERSONALITIES + 4);
  filter[n++] = ERROR(EPERM);
  // personality() only with a value Docker allows.
  filter[n++] = JUMP(BPF_JMP | BPF_JEQ | BPF_K, __NR_personality, 0, PERSONALITIES + 2);
  filter[n++] = LOAD(args[0]);
  for (unsigned i = 0; i < PERSONALITIES; i++)
    filter[n++] = JUMP(BPF_JMP | BPF_JEQ | BPF_K, personalities[i], (unsigned char)(PERSONALITIES - i), 0);
  filter[n++] = ERROR(EPERM);
  filter[n++] = RETURN(SECCOMP_RET_ALLOW);
  return n;
}

/** Applies the limits to this process. Returns the Landlock ABI (0 when none), or -1. */
static long confine(void) {
  if (prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) != 0) {
    fprintf(stderr, "volvel-confine: no_new_privs could not be set: %s\n", strerror(errno));
    return -1;
  }
  long abi = syscall(__NR_landlock_create_ruleset, NULL, 0, LANDLOCK_CREATE_RULESET_VERSION);
  if (abi < 0) abi = 0;
  if (abi >= 6) {
    struct {
      __u64 handled_access_fs, handled_access_net, scoped;
    } attr = {0, 0, SCOPE_ABSTRACT_UNIX_SOCKET | SCOPE_SIGNAL};
    int fd = syscall(__NR_landlock_create_ruleset, &attr, sizeof attr, 0);
    if (fd < 0 || syscall(__NR_landlock_restrict_self, fd, 0) != 0) {
      fprintf(stderr, "volvel-confine: the Landlock scopes could not be applied: %s\n", strerror(errno));
      return -1;
    }
    close(fd);
  }
  struct sock_fprog program = {.len = build(), .filter = filter};
  if (prctl(PR_SET_SECCOMP, SECCOMP_MODE_FILTER, &program) != 0) {
    fprintf(stderr, "volvel-confine: the seccomp filter could not be loaded: %s\n", strerror(errno));
    return -1;
  }
  return abi;
}

int main(int argc, char **argv) {
  if (argc < 2) {
    fprintf(stderr, "Usage: volvel-confine --check | volvel-confine <program> [arguments...]\n");
    return 2;
  }
  long abi = confine();
  if (abi < 0) return 126;
  if (strcmp(argv[1], "--check") == 0) {
    int unix_socket = socket(AF_UNIX, SOCK_STREAM, 0);
    int unix_errno = errno;
    // vsock reaches the virtual machine's host; packet sockets the wire; NETLINK_SOCK_DIAG (4)
    // lists every user's sockets. Each must be refused, as every family but IPv4, IPv6 and
    // netlink's routing protocol is.
    const int others[][3] = {{AF_VSOCK, SOCK_STREAM, 0}, {AF_PACKET, SOCK_DGRAM, 0}, {AF_NETLINK, SOCK_RAW, 4}};
    for (unsigned i = 0; i < sizeof others / sizeof others[0]; i++) {
      int fd = socket(others[i][0], others[i][1], others[i][2]);
      if (fd >= 0 || errno != EACCES) {
        fprintf(stderr, "volvel-confine: the limits did not hold: a socket of family %d was %s\n", others[i][0],
                fd >= 0 ? "made" : strerror(errno));
        return 126;
      }
    }
    int inet = socket(AF_INET, SOCK_STREAM, 0), route = socket(AF_NETLINK, SOCK_RAW, NETLINK_ROUTE);
    if (inet < 0 || route < 0) {
      fprintf(stderr, "volvel-confine: an IPv4 or a netlink routing socket was refused: %s\n", strerror(errno));
      return 126;
    }
    close(inet);
    close(route);
    int shm = shmget(IPC_PRIVATE, 4096, IPC_CREAT | 0600);
    int shm_errno = errno;
    char params[120] = {0};
    long ring = syscall(__NR_io_uring_setup, 1, params);
    int ring_errno = errno;
    long key = syscall(__NR_add_key, "user", "volvel-confine-check", "x", 1, KEY_SPEC_PROCESS_KEYRING);
    int key_errno = errno;
    pid_t child = (pid_t)syscall(__NR_clone, CLONE_NEWUSER | SIGCHLD, NULL, NULL, NULL, NULL);
    int clone_errno = errno;
    if (child == 0) _exit(0);
    if (unix_socket >= 0 || unix_errno != EACCES || shm >= 0 || shm_errno != EPERM || ring >= 0 ||
        ring_errno != ENOSYS || key >= 0 || key_errno != EPERM || child >= 0 || clone_errno != EPERM) {
      fprintf(stderr,
              "volvel-confine: the limits did not hold: unix socket %s, System V memory %s, io_uring %s, "
              "key %s, namespace %s\n",
              unix_socket >= 0 ? "made" : strerror(unix_errno), shm >= 0 ? "made" : strerror(shm_errno),
              ring >= 0 ? "made" : strerror(ring_errno), key >= 0 ? "made" : strerror(key_errno),
              child >= 0 ? "made" : strerror(clone_errno));
      return 126;
    }
    printf("seccomp filter loaded; Landlock ABI %ld%s\n", abi,
           abi >= 6 ? ", abstract unix socket and signal scopes applied" : ", scopes not available");
    return 0;
  }
  execvp(argv[1], argv + 1);
  fprintf(stderr, "volvel-confine: %s could not be started: %s\n", argv[1], strerror(errno));
  return 127;
}
