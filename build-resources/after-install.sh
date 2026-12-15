#!/bin/bash
# Phonect .deb post-install.
#
# Based on electron-builder's default after-install template, with two
# fixes for current Ubuntu (24.04+), where the app otherwise aborts
# before showing a window ("Trace/breakpoint trap (core dumped)"):
#
# 1. The default template only makes chrome-sandbox SUID-root when
#    `unshare --user` fails. That test runs as root during install and
#    succeeds even on Ubuntu versions where AppArmor blocks
#    unprivileged user namespaces for normal users, leaving no working
#    sandbox. Always install the SUID sandbox helper (like Chrome's
#    .deb does); Chromium still prefers user namespaces when available.
# 2. Install an AppArmor profile granting the `userns` permission, the
#    mechanism Ubuntu 24.04+ expects from Electron/Chromium apps, so
#    the namespace sandbox works for normal users too.

if type update-alternatives 2>/dev/null >&1; then
    # Remove previous link if it doesn't use update-alternatives
    if [ -L '/usr/bin/phonect' -a -e '/usr/bin/phonect' -a "`readlink '/usr/bin/phonect'`" != '/etc/alternatives/phonect' ]; then
        rm -f '/usr/bin/phonect'
    fi
    update-alternatives --install '/usr/bin/phonect' 'phonect' '/opt/Phonect/phonect' 100 || ln -sf '/opt/Phonect/phonect' '/usr/bin/phonect'
else
    ln -sf '/opt/Phonect/phonect' '/usr/bin/phonect'
fi

# SUID sandbox helper: always, see note 1 above.
if [ -e '/opt/Phonect/chrome-sandbox' ]; then
    chown root:root '/opt/Phonect/chrome-sandbox' || true
    chmod 4755 '/opt/Phonect/chrome-sandbox' || true
fi

# AppArmor profile for unprivileged user namespaces, see note 2 above.
if [ -d /etc/apparmor.d ]; then
    cat > /etc/apparmor.d/phonect <<'PROFILE'
abi <abi/4.0>,
include <tunables/global>

profile phonect /opt/Phonect/phonect flags=(unconfined) {
  userns,

  include if exists <local/phonect>
}
PROFILE
    if hash apparmor_parser 2>/dev/null; then
        apparmor_parser -r /etc/apparmor.d/phonect 2>/dev/null || true
    fi
fi

if hash update-mime-database 2>/dev/null; then
    update-mime-database /usr/share/mime || true
fi

if hash update-desktop-database 2>/dev/null; then
    update-desktop-database /usr/share/applications || true
fi
