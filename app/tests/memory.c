// Prints the memory of an app and of the WebKit processes it answers for, twice a second, and at the
// end, or on ctrl+C, the most each of them ever had. Usage: memory <pid of the app> <seconds>
#include <libproc.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

extern pid_t responsibility_get_pid_responsible_for_pid(pid_t);

typedef struct { pid_t pid; char name[64]; double now, most; } Seen;

static volatile sig_atomic_t stop;
static void on_stop(int s) { stop = s; }

int main(int argc, char **argv) {
    if (argc < 3) return 2;
    pid_t app = atoi(argv[1]), all[8192];
    Seen seen[256];
    int count = 0;
    double together = 0;
    signal(SIGINT, on_stop);
    for (int turn = 0; !stop && turn < atoi(argv[2]) * 2; turn++, usleep(500000)) {
        int n = proc_listallpids(all, sizeof all);
        double total = 0;
        for (int i = 0; i < count; i++) seen[i].now = 0;
        for (int i = 0; i < n; i++) {
            if (all[i] != app && responsibility_get_pid_responsible_for_pid(all[i]) != app) continue;
            struct rusage_info_v4 r;
            if (proc_pid_rusage(all[i], RUSAGE_INFO_V4, (rusage_info_t *)&r) != 0) continue;
            int k = 0;
            while (k < count && seen[k].pid != all[i]) k++;
            if (k == count) {
                if (count == 256) continue;
                seen[count++] = (Seen){.pid = all[i]};
                proc_name(all[i], seen[k].name, sizeof seen[k].name);
            }
            seen[k].now = r.ri_phys_footprint / 1048576.0;
            if (r.ri_lifetime_max_phys_footprint / 1048576.0 > seen[k].most) seen[k].most = r.ri_lifetime_max_phys_footprint / 1048576.0;
            total += seen[k].now;
        }
        if (total > together) together = total;
        if (turn % 10 == 0) {
            printf("%4d s ", turn / 2);
            for (int i = 0; i < count; i++) if (seen[i].now > 0) printf(" %s %.0f", strrchr(seen[i].name, '.') ? strrchr(seen[i].name, '.') + 1 : seen[i].name, seen[i].now);
            printf("  all %.0f MB\n", total);
            fflush(stdout);
        }
    }
    puts("most ever, MB:");
    for (int i = 0; i < count; i++) printf("  %-28s %d  %.0f\n", seen[i].name, seen[i].pid, seen[i].most);
    printf("  all at one time %.0f\n", together);
}
