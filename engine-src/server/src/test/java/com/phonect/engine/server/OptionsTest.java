package com.phonect.engine.server;

/** Standalone arg-parsing checks; run by test/options.test.js. */
public final class OptionsTest {
    public static void main(String[] args) {
        Options o = Options.parse(new String[]{
            "socket=phonect_ab12cd34", "tunnelForward=false",
            "maxSize=1280", "bitRate=8000000", "fps=60"});
        check("phonect_ab12cd34".equals(o.socketName), "socket name parsed");
        check(!o.tunnelForward, "tunnelForward=false parsed (connect via abstract socket)");
        check(o.maxSize == 1280 && o.bitRate == 8000000 && o.fps == 60, "numeric args parsed");

        Options f = Options.parse(new String[]{"socket=phonect_x", "tunnelForward=true"});
        check(f.tunnelForward, "tunnelForward=true parsed (listen)");
        System.out.println("OptionsTest OK");
    }

    private static void check(boolean ok, String label) {
        if (!ok) throw new AssertionError(label);
    }
}
