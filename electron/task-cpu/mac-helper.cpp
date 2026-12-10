#include <libproc.h>
#include <mach/mach.h>
#include <mach/mach_time.h>
#include <poll.h>
#include <signal.h>
#include <fcntl.h>
#include <sys/file.h>
#include <sys/sysctl.h>
#include <unistd.h>

#include <algorithm>
#include <cerrno>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <map>
#include <set>
#include <sstream>
#include <stdexcept>
#include <string>
#include <vector>

// Public Mach suspension tokens are independent of BSD stop signals. XNU's
// read-port lookup is exported by libSystem starting in macOS 11.3.
extern "C" int task_read_for_pid(mach_port_t, int, mach_port_t *);

using Birth = uint64_t;
struct Process {
    pid_t pid, parent, group;
    Birth birth;
};

static Birth birth(uint64_t sec, uint64_t usec) { return sec * 1000000 + usec; }

static std::map<pid_t, Process> snapshot() {
    int mib[] = {CTL_KERN, KERN_PROC, KERN_PROC_UID, static_cast<int>(geteuid())};
    size_t bytes = 0;
    for (;;) {
        if (sysctl(mib, 4, nullptr, &bytes, nullptr, 0) < 0)
            throw std::runtime_error("Cannot list native task processes.");
        std::vector<kinfo_proc> table(bytes / sizeof(kinfo_proc) + 32);
        bytes = table.size() * sizeof(kinfo_proc);
        if (sysctl(mib, 4, table.data(), &bytes, nullptr, 0) < 0) {
            if (errno == ENOMEM) continue;
            throw std::runtime_error("Cannot read native task processes.");
        }
        std::map<pid_t, Process> result;
        for (size_t i = 0; i < bytes / sizeof(kinfo_proc); ++i) {
            const auto &p = table[i];
            auto started = p.kp_proc.p_starttime;
            pid_t pid = p.kp_proc.p_pid;
            result.emplace(pid, Process{pid, p.kp_eproc.e_ppid, p.kp_eproc.e_pgid,
                                        birth(started.tv_sec, started.tv_usec)});
        }
        return result;
    }
}

static bool bsdInfo(const Process &p, proc_bsdinfo &info) {
    return proc_pidinfo(p.pid, PROC_PIDTBSDINFO, 0, &info, sizeof(info)) == sizeof(info) &&
           birth(info.pbi_start_tvsec, info.pbi_start_tvusec) == p.birth;
}

using Identity = std::pair<pid_t, Birth>;

class Suspensions {
    std::map<Identity, task_suspension_token_t> tokens;

public:
    bool pause(const Process &p) {
        const Identity id{p.pid, p.birth};
        if (tokens.count(id)) return true;
        proc_bsdinfo info{};
        if (!bsdInfo(p, info) || info.pbi_status == SZOMB || info.pbi_status == SSTOP ||
            (info.pbi_flags & PROC_FLAG_INEXIT)) return true;
        mach_port_t port = MACH_PORT_NULL;
        if (task_read_for_pid(mach_task_self(), p.pid, &port) != 0 || !MACH_PORT_VALID(port))
            return false;
        // Verify the BSD identity after lookup. The port subsequently names
        // this Mach task even if the process exits, execs, or its PID is reused.
        bool ok = true;
        if (bsdInfo(p, info)) {
            task_suspension_token_t token = MACH_PORT_NULL;
            ok = task_suspend2(port, &token) == KERN_SUCCESS;
            if (ok) tokens.emplace(id, token);
        }
        mach_port_deallocate(mach_task_self(), port);
        return ok;
    }

    void resume() {
        for (const auto &entry : tokens) task_resume2(entry.second);
        tokens.clear();
    }
};

// A process can finish before the controller receives its spawn event. The
// OS lock keeps new launches behind outstanding debt and opens on helper exit.
static void lockGate(int fd, int operation) {
    while (flock(fd, operation) != 0) {
        if (errno != EINTR) throw std::runtime_error("Cannot update the CPU launch gate.");
    }
}

static int launch(const char *gate, char **args) {
    int fd = open(gate, O_RDONLY | O_CLOEXEC | O_NOFOLLOW);
    // Disabling or closing the controller can remove the gate during launch.
    if (fd >= 0) {
        lockGate(fd, LOCK_SH);
        close(fd);
    } else if (errno != ENOENT) {
        throw std::runtime_error("Cannot open the CPU launch gate.");
    }
    execvp(args[0], args);
    int error = errno;
    perror(args[0]);
    return error == ENOENT ? 127 : 126;
}

static constexpr int sampleMs = 20;

struct Target {
    Process process;
    Identity root;
    bool usingCpu = false;
};

class Limiter {
    Suspensions suspensions;
    pid_t app;
    int gate;
    bool closedGate = false;
    std::set<Identity> denied;
    double deniedExcess = 0;
    uuid_t helperUuid{};
    int percent = 100;
    std::map<pid_t, Birth> roots;
    std::map<pid_t, Birth> descendants;
    std::map<Identity, pid_t> sessionMembers;
    std::vector<Target> targets;
    struct Usage {
        uint64_t cpu = 0;
        bool direct = false;
        unsigned liveProcesses = 0;
    };
    std::map<Identity, Usage> previous;
    std::map<Identity, uint64_t> previousSelf;
    uint64_t lastSample = 0;
    uint64_t lastDiscovery = 0;
    uint64_t enabledAt = 0;
    uint64_t lastAppReaped = 0;
    bool missedRegistration = false;
    double debt = 0;
    mach_timebase_info_data_t timebase{};
    const long cpus = sysconf(_SC_NPROCESSORS_ONLN);

    std::set<pid_t> includeSessionJobs(const std::map<pid_t, Process> &table,
                                      std::map<pid_t, Birth> &seeds) {
        // Only a registered session leader (forkpty or detached spawn) can
        // establish ownership. A normal child can share Electron's session.
        for (const auto &[pid, started] : seeds) {
            if (roots.count(pid) && table.at(pid).group == pid && getsid(pid) == pid)
                sessionMembers[{pid, started}] = pid;
        }
        if (sessionMembers.empty()) return {};

        // An intermediate shell can exit between samples. Its reparented
        // worker crosses a process-group boundary when adopted from outside
        // the session. Descendants within each group are reached by BFS.
        std::multimap<pid_t, Process> candidates;
        for (const auto &[pid, p] : table) {
            if (pid <= 1 || seeds.count(pid)) continue;
            auto parent = table.find(p.parent);
            if (parent == table.end() || parent->second.group != p.group)
                candidates.emplace(getsid(pid), p);
        }
        // Validate an original member *after* collecting candidates, so a
        // recycled numeric session ID cannot enroll a foreign job.
        std::set<pid_t> owned;
        proc_bsdinfo info{};
        for (const auto &[identity, sid] : sessionMembers) {
            auto [pid, started] = identity;
            auto seed = seeds.find(pid);
            if (!owned.count(sid) && seed != seeds.end() && seed->second == started &&
                getsid(pid) == sid && bsdInfo(table.at(pid), info)) owned.insert(sid);
        }
        sessionMembers.clear();
        for (pid_t sid : owned) {
            auto [begin, end] = candidates.equal_range(sid);
            for (auto it = begin; it != end; ++it) {
                const auto &p = it->second;
                if (bsdInfo(p, info)) seeds.emplace(p.pid, p.birth);
            }
        }
        return owned;
    }

public:
    Limiter(pid_t app, int gate) : app(app), gate(gate) {
        mach_timebase_info(&timebase);
        rusage_info_v2 own{};
        if (proc_pid_rusage(getpid(), RUSAGE_INFO_V2, reinterpret_cast<rusage_info_t *>(&own)) != 0)
            throw std::runtime_error("Cannot identify the CPU launch wrapper.");
        std::memcpy(helperUuid, own.ri_uuid, sizeof(helperUuid));
    }

    void gateLaunches(bool closed) {
        if (closed == closedGate) return;
        // A user could stop a launcher while it briefly holds a shared lock.
        // Keep servicing stdin and retry on the next sample in that case.
        if (closed && flock(gate, LOCK_EX | LOCK_NB) < 0) {
            if (errno == EWOULDBLOCK || errno == EINTR) return;
            throw std::runtime_error("Cannot close the CPU launch gate.");
        }
        if (!closed) lockGate(gate, LOCK_UN);
        closedGate = closed;
    }

    void configure(const std::string &line) {
        std::map<pid_t, Process> table;
        std::istringstream input(line);
        int nextPercent;
        if (!(input >> nextPercent) || nextPercent < 1 || nextPercent > 100)
            throw std::runtime_error("Invalid CPU target.");
        if (nextPercent != percent) {
            lastSample = 0;
            debt = 0;
            deniedExcess = 0;
            denied.clear();
            enabledAt = mach_absolute_time();
            lastDiscovery = 0;
            percent = nextPercent;
        }
        std::map<pid_t, Birth> next;
        pid_t pid;
        while (input >> pid) {
            if (roots.count(pid)) {
                next[pid] = roots.at(pid);
                continue;
            }
            if (table.empty()) table = snapshot();
            auto entry = table.find(pid);
            if (pid <= 1 || pid == app) continue;
            // A directly spawned, already-reaped command may exist only in
            // the trusted launch/exit stream and the app's child CPU counters.
            if (entry == table.end()) { missedRegistration = true; continue; }
            // Accept only live descendants of the Electron process.
            auto ancestor = entry;
            while (ancestor != table.end() && ancestor->second.parent > 1 && ancestor->second.parent != app)
                ancestor = table.find(ancestor->second.parent);
            if (ancestor != table.end() && ancestor->second.parent == app) {
                next[pid] = entry->second.birth;
                if (entry->second.group == pid) lastDiscovery = 0;
            }
        }
        roots.swap(next);
    }

    void disable() {
        percent = 100;
        roots.clear();
        // Keep birth identities of observed descendants for the next enable.
        // The event loop sleeps on stdin without sampling in this state.
    }

    bool active() const { return percent < 100 && (!roots.empty() || !descendants.empty()); }

    void refreshTargets(bool discoverSessions = false) {
        auto table = snapshot();
        std::multimap<pid_t, pid_t> children;
        for (const auto &[pid, p] : table) children.emplace(p.parent, pid);
        targets.clear();
        // A known descendant can reparent to launchd and outlive its task's
        // root. Keep its original birth identity until that process exits.
        auto seeds = descendants;
        for (auto [pid, started] : roots) seeds[pid] = started;
        for (auto it = seeds.begin(); it != seeds.end();) {
            auto live = table.find(it->first);
            if (live == table.end() || live->second.birth != it->second) it = seeds.erase(it);
            else ++it;
        }
        auto sessions = discoverSessions ? includeSessionJobs(table, seeds) : std::set<pid_t>{};
        descendants.clear();
        std::set<pid_t> seen;
        for (const auto &seed : seeds) {
            auto &p = table.at(seed.first);
            auto ancestor = table.find(p.parent);
            while (ancestor != table.end() && ancestor->first > 1 && !seeds.count(ancestor->first))
                ancestor = table.find(ancestor->second.parent);
            if (ancestor != table.end() && seeds.count(ancestor->first)) continue;
            seen.insert(p.pid);
            targets.push_back({p, {p.pid, p.birth}});
        }
        for (size_t i = 0; i < targets.size(); ++i) {
            auto p = targets[i].process;
            auto root = targets[i].root;
            if (!roots.count(p.pid)) descendants[p.pid] = p.birth;
            if (!sessions.empty()) {
                auto sid = getsid(p.pid);
                if (sessions.count(sid)) sessionMembers[{p.pid, p.birth}] = sid;
            }
            auto [begin, end] = children.equal_range(p.pid);
            for (auto child = begin; child != end; ++child) {
                if (!seen.insert(child->second).second) continue;
                auto entry = table.at(child->second);
                targets.push_back({entry, root});
            }
        }
    }

    // The available CPU time is shared by every registered root. Debt survives
    // an empty root set, so replacing short jobs cannot restart the budget.
    int update() {
        if (percent == 100) {
            suspensions.resume();
            gateLaunches(false);
            return -1;
        }
        const auto now = mach_absolute_time();
        bool discover = !lastDiscovery || (now - lastDiscovery) * double(timebase.numer) /
                                          timebase.denom >= 250e6;
        refreshTargets(discover);
        if (discover) lastDiscovery = now;
        std::map<Identity, Usage> current;
        std::map<Identity, uint64_t> selfCpu;
        std::set<Identity> newRoots;
        for (auto &[p, root, usingCpu] : targets) {
            rusage_info_v2 usage{};
            if (proc_pid_rusage(p.pid, RUSAGE_INFO_V2, reinterpret_cast<rusage_info_t *>(&usage)) != 0) {
                if (errno == EPERM || errno == EACCES)
                    throw std::runtime_error("macOS denied access to task CPU accounting.");
                continue;
            }
            // Sleeping ancestors and gated launch wrappers need no Mach port.
            // A task that starts working becomes eligible at its next sample.
            const Identity id{p.pid, p.birth};
            const auto used = usage.ri_user_time + usage.ri_system_time;
            selfCpu[id] = used;
            auto before = previousSelf.find(id);
            bool active = before == previousSelf.end() || before->second != used;
            usingCpu = active && std::memcmp(helperUuid, usage.ri_uuid, sizeof(helperUuid)) != 0;
            auto &group = current[root];
            group.cpu += used + usage.ri_child_user_time + usage.ri_child_system_time;
            if (!usage.ri_proc_exit_abstime) ++group.liveProcesses;
            if (root.first == p.pid) {
                group.direct = p.parent == app;
                if (usage.ri_proc_start_abstime >= enabledAt && roots.count(p.pid)) newRoots.insert(root);
            }
        }
        rusage_info_v2 appUsage{};
        if (proc_pid_rusage(app, RUSAGE_INFO_V2, reinterpret_cast<rusage_info_t *>(&appUsage)) != 0)
            throw std::runtime_error("Cannot read the app's reaped-child CPU time.");
        const uint64_t reaped = appUsage.ri_child_user_time + appUsage.ri_child_system_time;
        const double budget = percent * cpus / 100.0;
        if (lastSample) {
            double consumed = 0;
            uint64_t previouslyCharged = 0;
            const double ticksPerMs = 1e6 * timebase.denom / timebase.numer;
            // An unobserved short command can have run before its spawn event
            // reached us. Give it at most one sample of unmeasured runtime.
            double missingCpu = missedRegistration ? sampleMs * ticksPerMs * cpus : 0;
            for (const auto &[id, before] : previous) {
                if (auto after = current.find(id); after != current.end()) {
                    if (after->second.cpu > before.cpu) consumed += after->second.cpu - before.cpu;
                } else if (before.direct) {
                    proc_bsdinfo info{};
                    Process p{id.first, 0, 0, id.second};
                    if (!bsdInfo(p, info) || info.pbi_status == SZOMB) {
                        previouslyCharged += before.cpu;
                        missingCpu += (now - lastSample) * double(before.liveProcesses);
                    }
                }
            }
            for (const auto &id : newRoots)
                if (!previous.count(id)) consumed += current.at(id).cpu;
            // A direct root transfers its entire lifetime into its parent's
            // counters when reaped. Only consult that delta for a missing
            // registered root and subtract CPU already seen while it was live.
            // Electron can also reap an unrelated long-dead child in this
            // interval. Bound this ambiguous estimate both by the missing
            // processes' last time slice and by 80 ms of the shared budget.
            if (reaped >= lastAppReaped && reaped - lastAppReaped > previouslyCharged) {
                double residual = reaped - lastAppReaped - previouslyCharged;
                consumed += std::min({residual, missingCpu, 80 * ticksPerMs * budget});
            }
            double excess = consumed - (now - lastSample) * budget;
            debt = std::max(0.0, debt + excess);
            // An inaccessible but sleeping system shell must not prevent
            // throttling its eligible foreground job. Fail if usage keeps
            // exceeding the shared budget while the accessible tasks are held.
            if (closedGate && !denied.empty()) {
                deniedExcess = std::max(0.0, deniedExcess + excess);
                if (deniedExcess / budget * timebase.numer / timebase.denom > 300e6)
                    throw std::runtime_error(
                        "macOS denied task read access. The native workload exceeds the CPU target.");
            } else {
                deniedExcess = 0;
            }
        }
        previous.swap(current);
        previousSelf.swap(selfCpu);
        lastAppReaped = reaped;
        lastSample = now;
        missedRegistration = false;
        gateLaunches(debt > 0);
        if (debt > 0) {
            std::set<Identity> stillDenied;
            for (const auto &target : targets) {
                const auto &p = target.process;
                Identity id{p.pid, p.birth};
                if (target.usingCpu) {
                    if (!suspensions.pause(p)) stillDenied.insert(id);
                } else if (denied.count(id)) {
                    stillDenied.insert(id);
                }
            }
            denied.swap(stillDenied);
            // Wake to repay measured debt. Configuration input wakes poll early,
            // enrolling newly launched processes in an existing pause immediately.
            double ms = debt / budget * timebase.numer / timebase.denom / 1e6;
            return std::clamp(static_cast<int>(std::ceil(std::min(ms, 80.0))), 1, 80);
        }
        suspensions.resume();
        denied.clear();
        return active() ? sampleMs : -1;
    }
};

static void run(const char *gatePath) {
    pid_t app = getppid();
    if (app <= 1) return;
    int gate = open(gatePath, O_RDWR | O_CREAT | O_EXCL | O_CLOEXEC, 0600);
    if (gate < 0) throw std::runtime_error("Cannot create the task CPU launch gate.");
    Limiter limiter(app, gate);
    puts("ready");
    fflush(stdout);
    std::string buffer;
    int delay = -1;
    for (;;) {
        pollfd input{STDIN_FILENO, POLLIN, 0};
        auto result = poll(&input, 1, delay);
        if (result < 0 && errno == EINTR) continue;
        if (result < 0) throw std::runtime_error("Cannot read CPU limiter configuration.");
        if (result == 0) {
            delay = limiter.update();
            continue;
        }
        char bytes[4096];
        auto length = read(STDIN_FILENO, bytes, sizeof(bytes));
        if (length <= 0) {
            unlink(gatePath);
            return;
        }
        buffer.append(bytes, length);
        size_t newline;
        while ((newline = buffer.find('\n')) != std::string::npos) {
            auto line = buffer.substr(0, newline);
            buffer.erase(0, newline + 1);
            if (line == "off") {
                limiter.disable();
                delay = limiter.update();
                puts("off");
                fflush(stdout);
            } else {
                limiter.configure(line);
                delay = limiter.update();
            }
        }
    }
}

int main(int argc, char **argv) {
    try {
        if (argc >= 4 && std::string(argv[1]) == "exec") return launch(argv[2], &argv[3]);
        if (argc != 2) throw std::runtime_error("Expected a CPU launch gate path.");
        run(argv[1]);
        return 0;
    } catch (const std::exception &error) {
        // Exiting drops every outstanding Mach send-once suspension token.
        fprintf(stderr, "%s\n", error.what());
        return 1;
    }
}
