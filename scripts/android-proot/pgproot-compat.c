/*
 * Local-only compatibility shim for running PostgreSQL 16 inside the DSH
 * Android proot environment (tawcroot). Never used by Docker/production.
 *
 * Problems in this environment:
 *  1. tawcroot fakes uid=0 and cannot chown; PostgreSQL refuses to run as root
 *     and compares data-dir owner against geteuid().
 *  2. seccomp blocks System V shmget(), but PostgreSQL needs a small SysV
 *     shared-memory segment as its data-directory interlock even when main
 *     shared memory uses mmap.
 *
 * This shim reports uid/gid 100/103 (postgres) and maps stat owners to that
 * identity, and emulates shmget/shmat/shmdt/shmctl with small mmap-backed
 * files under /tmp/kf-pgshm. It is a development-only workaround for this
 * device; standard Linux and Docker use real PostgreSQL without it.
 */
#define _GNU_SOURCE
#include <sys/types.h>
#include <sys/stat.h>
#include <sys/mman.h>
#include <sys/ipc.h>
#include <sys/shm.h>
#include <unistd.h>
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

#define FAKE_UID 100
#define FAKE_GID 103
#define SHM_DIR "/tmp/kf-pgshm"

uid_t getuid(void) { return FAKE_UID; }
uid_t geteuid(void) { return FAKE_UID; }
gid_t getgid(void) { return FAKE_GID; }
gid_t getegid(void) { return FAKE_GID; }

static void fix_stat(struct stat *st) {
    if (!st) return;
    if (st->st_uid == 0 || st->st_uid > 1000000) st->st_uid = FAKE_UID;
    if (st->st_gid == 0 || st->st_gid > 1000000) st->st_gid = FAKE_GID;
}

int stat(const char *path, struct stat *st) {
    static int (*real_fn)(const char *, struct stat *);
    if (!real_fn) real_fn = dlsym(RTLD_NEXT, "stat");
    if (!real_fn) { errno = ENOSYS; return -1; }
    int r = real_fn(path, st);
    if (r == 0) fix_stat(st);
    return r;
}
int lstat(const char *path, struct stat *st) {
    static int (*real_fn)(const char *, struct stat *);
    if (!real_fn) real_fn = dlsym(RTLD_NEXT, "lstat");
    if (!real_fn) { errno = ENOSYS; return -1; }
    int r = real_fn(path, st);
    if (r == 0) fix_stat(st);
    return r;
}
int fstat(int fd, struct stat *st) {
    static int (*real_fn)(int, struct stat *);
    if (!real_fn) real_fn = dlsym(RTLD_NEXT, "fstat");
    if (!real_fn) { errno = ENOSYS; return -1; }
    int r = real_fn(fd, st);
    if (r == 0) fix_stat(st);
    return r;
}
int fstatat(int dirfd, const char *path, struct stat *st, int flags) {
    static int (*real_fn)(int, const char *, struct stat *, int);
    if (!real_fn) real_fn = dlsym(RTLD_NEXT, "fstatat");
    if (!real_fn) { errno = ENOSYS; return -1; }
    int r = real_fn(dirfd, path, st, flags);
    if (r == 0) fix_stat(st);
    return r;
}

/* ---- Tiny SysV shared-memory emulation ---- */
#define MAX_SEGS 128

typedef struct {
    int used;
    int shmid;
    key_t key;
    size_t size;
    char path[256];
    int deleted;
} Seg;

static Seg segs[MAX_SEGS];
static int next_private_id = 0x40000000;
static int segs_ready = 0;

static void ensure_dir(void) {
    if (segs_ready) return;
    mkdir(SHM_DIR, 0700);
    segs_ready = 1;
}

static Seg *find_by_key(key_t key) {
    for (int i = 0; i < MAX_SEGS; i++)
        if (segs[i].used && !segs[i].deleted && segs[i].key == key) return &segs[i];
    return NULL;
}
static Seg *find_by_id(int shmid) {
    for (int i = 0; i < MAX_SEGS; i++)
        if (segs[i].used && !segs[i].deleted && segs[i].shmid == shmid) return &segs[i];
    return NULL;
}
static Seg *alloc_seg(void) {
    for (int i = 0; i < MAX_SEGS; i++)
        if (!segs[i].used) return &segs[i];
    return NULL;
}

static int make_file(const char *path, size_t size, int excl) {
    int fd = open(path, O_RDWR | O_CREAT | (excl ? O_EXCL : 0), 0600);
    if (fd < 0) return -1;
    if (ftruncate(fd, (off_t)size) != 0) {
        int e = errno; close(fd); errno = e; return -1;
    }
    close(fd);
    return 0;
}

int shmget(key_t key, size_t size, int shmflg) {
    ensure_dir();
    if (size == 0) size = 1;

    Seg *existing = (key == IPC_PRIVATE) ? NULL : find_by_key(key);
    if (existing) {
        if ((shmflg & IPC_CREAT) && (shmflg & IPC_EXCL)) { errno = EEXIST; return -1; }
        if (size > existing->size) {
            int fd = open(existing->path, O_RDWR);
            if (fd >= 0) { ftruncate(fd, (off_t)size); close(fd); existing->size = size; }
        }
        return existing->shmid;
    }
    if (!(shmflg & IPC_CREAT)) { errno = ENOENT; return -1; }

    Seg *seg = alloc_seg();
    if (!seg) { errno = ENOSPC; return -1; }

    char path[256];
    int shmid;
    if (key == IPC_PRIVATE) {
        shmid = next_private_id++;
        snprintf(path, sizeof(path), "%s/priv-%d-%ld", SHM_DIR, shmid, (long)getpid());
    } else {
        shmid = (int)((unsigned long)key & 0x7fffffffUL);
        if (shmid == 0) shmid = 1;
        snprintf(path, sizeof(path), "%s/key-%08x", SHM_DIR, (unsigned int)key);
    }

    int excl = (shmflg & IPC_CREAT) && (shmflg & IPC_EXCL);
    if (make_file(path, size, excl) != 0) {
        if (errno == EEXIST) {
            /* Another process created it between our lookup and open(). */
            if (key != IPC_PRIVATE) {
                Seg *other = find_by_key(key);
                if (other) return other->shmid;
                int fd = open(path, O_RDWR);
                if (fd >= 0) {
                    /* adopt the existing segment */
                    close(fd);
                    seg->used = 1; seg->shmid = shmid; seg->key = key; seg->size = size;
                    snprintf(seg->path, sizeof(seg->path), "%s", path);
                    seg->deleted = 0;
                    return shmid;
                }
            }
            errno = EEXIST;
        }
        return -1;
    }

    seg->used = 1; seg->shmid = shmid; seg->key = key; seg->size = size; seg->deleted = 0;
    snprintf(seg->path, sizeof(seg->path), "%s", path);
    return shmid;
}

void *shmat(int shmid, const void *shmaddr, int shmflg) {
    Seg *seg = find_by_id(shmid);
    if (!seg) { errno = EINVAL; return (void *)-1; }
    int fd = open(seg->path, O_RDWR);
    if (fd < 0) { errno = EACCES; return (void *)-1; }
    int prot = (shmflg & SHM_RDONLY) ? PROT_READ : (PROT_READ | PROT_WRITE);
    void *p = mmap((void *)shmaddr, seg->size, prot, MAP_SHARED, fd, 0);
    int e = errno;
    close(fd);
    if (p == MAP_FAILED) { errno = e; return (void *)-1; }
    return p;
}

int shmdt(const void *shmaddr) {
    if (!shmaddr) { errno = EINVAL; return -1; }
    /* Find the mapping by scanning /proc/self/maps is overkill; unmap with
       the largest registered size is unsafe. Ask the kernel to unmap nothing
       and rely on known segments: try each recorded size. */
    for (int i = 0; i < MAX_SEGS; i++) {
        if (segs[i].used && segs[i].size > 0) {
            if (munmap((void *)shmaddr, segs[i].size) == 0) return 0;
        }
    }
    errno = EINVAL;
    return -1;
}

int shmctl(int shmid, int cmd, struct shmid_ds *buf) {
    Seg *seg = find_by_id(shmid);
    if (!seg && cmd != SHM_INFO && cmd != SHM_STAT) { errno = EINVAL; return -1; }
    switch (cmd) {
        case IPC_STAT: {
            if (!buf) { errno = EFAULT; return -1; }
            memset(buf, 0, sizeof(*buf));
            buf->shm_perm.__key = seg->key;
            buf->shm_perm.uid = FAKE_UID;
            buf->shm_perm.gid = FAKE_GID;
            buf->shm_perm.cuid = FAKE_UID;
            buf->shm_perm.cgid = FAKE_GID;
            buf->shm_perm.mode = 0600;
            buf->shm_segsz = seg->size;
            buf->shm_nattch = 0;
            buf->shm_lpid = 0;
            buf->shm_cpid = (pid_t)getpid();
            buf->shm_atime = buf->shm_dtime = buf->shm_ctime = time(NULL);
            return 0;
        }
        case IPC_SET:
            return 0;
        case IPC_RMID:
            seg->deleted = 1;
            unlink(seg->path);
            return 0;
        case SHM_INFO:
        case SHM_STAT:
            if (cmd == SHM_INFO && buf) memset(buf, 0, sizeof(*buf));
            errno = EINVAL;
            return -1;
        default:
            errno = EINVAL;
            return -1;
    }
}
