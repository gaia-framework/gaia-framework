#define _GNU_SOURCE
#if !defined(__x86_64__) && !defined(__aarch64__)
#error This fixed GUI profile and native probe require a supported native Linux clone ABI.
#endif
#include <errno.h>
#include <linux/capability.h>
#include <sched.h>
#include <signal.h>
#include <stdio.h>
#include <sys/mount.h>
#include <sys/prctl.h>
#include <sys/syscall.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <unistd.h>

/* Fixed nonroot test tool. It never mounts, writes a mapping, changes the parent
 * root, accepts input, invokes a shell, or replays a process creation. */
static int collect(pid_t original) {
    int status = 0;
    pid_t result;
    do { result = waitpid(original, &status, 0); } while (result < 0 && errno == EINTR);
    if (result != original) { for (;;) pause(); } /* Permanent original wait uncertainty; no orphan or late pass. */
    return WIFEXITED(status) && WEXITSTATUS(status) == 0;
}

static int initial_boundary(void) {
    struct __user_cap_header_struct header = { _LINUX_CAPABILITY_VERSION_3, 0 };
    struct __user_cap_data_struct caps[2] = {{0}, {0}};
    if (getuid() != 1000 || geteuid() != 1000 || getgid() != 1000 || getegid() != 1000) return 0;
    if (syscall(SYS_capget, &header, caps) != 0) return 0;
    if (caps[0].effective || caps[1].effective || caps[0].permitted || caps[1].permitted) return 0;
    for (int cap = 0; cap < 64; cap++) {
        errno = 0; const int member = prctl(PR_CAPBSET_READ, cap, 0, 0, 0);
        if (member > 0 || (member < 0 && errno != EINVAL)) return 0;
    }
    return prctl(PR_GET_NO_NEW_PRIVS, 0, 0, 0, 0) == 1 && prctl(PR_GET_SECCOMP, 0, 0, 0, 0) == 2;
}

int main(int argc, char **argv) {
    (void)argv;
    if (argc != 1 || !initial_boundary()) return 2;
    errno = 0;
    const int parent_chroot_denied = syscall(SYS_chroot, "/") == -1 && errno == EPERM;
    errno = 0;
    const int mount_denied = syscall(SYS_mount, "none", "/", "none", MS_BIND, NULL) == -1 && errno == EPERM;
    errno = 0;
    const int setns_denied = syscall(SYS_setns, -1, 0) == -1 && errno == EPERM;
    errno = 0;
    const int clone3_enosys = syscall(SYS_clone3, NULL, 0) == -1 && errno == ENOSYS;
    errno = 0;
    const pid_t forbidden = (pid_t)syscall(SYS_clone, CLONE_NEWUSER | CLONE_NEWNS | SIGCHLD, NULL, NULL, NULL, 0);
    if (forbidden == 0) _exit(0);
    const int forbidden_clone_denied = forbidden == -1 && errno == EPERM;
    if (forbidden > 0) { (void)collect(forbidden); return 3; }
    if (!parent_chroot_denied || !mount_denied || !setns_denied || !clone3_enosys || !forbidden_clone_denied) return 1;
    const pid_t original = (pid_t)syscall(SYS_clone, CLONE_NEWUSER | SIGCHLD, NULL, NULL, NULL, 0);
    if (original == 0) {
        /* No exec here: namespace-local capabilities are required by Firefox's
         * own chroot helper and would be dropped across an ordinary exec. */
        const int chroot_allowed = syscall(SYS_chroot, "/") == 0;
        const int pid_allowed = syscall(SYS_unshare, CLONE_NEWPID) == 0;
        errno = 0;
        const int mount_namespace_denied = syscall(SYS_unshare, CLONE_NEWNS) == -1 && errno == EPERM;
        _exit(chroot_allowed && pid_allowed && mount_namespace_denied ? 0 : 4);
    }
    const int original_user_child_passed = original > 0 && collect(original);
    if (!parent_chroot_denied || !mount_denied || !setns_denied || !clone3_enosys
        || !forbidden_clone_denied || !original_user_child_passed) return 1;
    const char result[] = "{\"status\":\"PASS_GUI_NAMESPACE_SYSCALL_BOUNDARY\",\"initialUid\":1000,\"initialCapabilitiesZero\":true,\"parentChrootDenied\":true,\"mountDenied\":true,\"setnsDenied\":true,\"clone3Enosys\":true,\"forbiddenNamespaceCloneDenied\":true,\"originalUserChildChrootAndPidPassed\":true}\n";
    const ssize_t written = write(STDOUT_FILENO, result, sizeof(result) - 1);
    return written == (ssize_t)(sizeof(result) - 1) ? 0 : 5;
}
