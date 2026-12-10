/*
 * Animated introduction to Model Predictive Control.
 *
 * The robot is driven by an actual (tiny) MPC: at every step it samples
 * steering sequences over a finite horizon, discards the ones that collide,
 * keeps the cheapest one, applies only its beginning, and starts over.
 *
 * Each animated slide is a <section data-mpc="...">. The number of visible
 * fragments in the section is the "stage" of the animation, so it follows the
 * clicker in both directions.
 */
(function () {

    const colors = {
        future: '#12304f',
        best: '#0a7d3c',
        bad: '#d00000',
        trail: '#ffffff',
        cable: '#8fbf2f',
    };

    const RESOLUTION = 2; // canvas pixels per slide pixel, to stay sharp on large screens

    const clamp = (v, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));
    const ease = (v) => { const c = clamp(v); return c * c * (3 - 2 * c); };
    const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

    const load_image = (src) => {
        const image = new Image();
        image.src = src;
        return image;
    };

    const sprites = {
        rov: load_image('./media/mpc_rov.png'),
        fish: load_image('./media/mpc_clownfish.png'),
        octopus: load_image('./media/mpc_octopus.png'),
        boat: load_image('./media/mpc_boat.png'),
    };

    /*********************************************
     * World
     *********************************************/

    // Low-poly rock, in units of its width and height, origin at the middle of its base
    const rock_vertices = [
        [-.50, 0], [-.42, -.30], [-.27, -.52], [-.14, -.88], [.04, -1], [.17, -.90], [.25, -.58], [.40, -.34], [.50, 0],
        [-.05, -.60], [.10, -.33], [-.22, -.22], [.27, -.14], [-.10, 0], [.20, 0],
    ];
    const rock_outline_size = 9;
    const rock_facets = [
        [0, 1, 11, '#aeb6bc'], [1, 2, 11, '#c3cacf'], [2, 9, 11, '#9aa3aa'], [2, 3, 9, '#b7bfc5'], [3, 4, 9, '#d3d9dd'],
        [4, 5, 9, '#a5adb3'], [5, 6, 9, '#7d868d'], [6, 10, 9, '#6f787f'], [9, 10, 11, '#8b949b'], [6, 7, 10, '#899299'],
        [7, 12, 10, '#676f76'], [7, 8, 12, '#757e85'], [0, 11, 13, '#838c93'], [11, 10, 13, '#737c83'],
        [10, 12, 14, '#5a6269'], [10, 14, 13, '#626a71'], [12, 8, 14, '#4f575d'],
    ];

    const segment_distance = (p, a, b) => {
        const dx = b.x - a.x, dy = b.y - a.y;
        const t = clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy));
        return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
    };

    const side = (p, a, b) => Math.sign((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x));

    const segments_distance = (a, b, c, d) => {
        if (side(a, c, d) !== side(b, c, d) && side(c, a, b) !== side(d, a, b)) return 0;
        return Math.min(segment_distance(a, c, d), segment_distance(b, c, d),
            segment_distance(c, a, b), segment_distance(d, a, b));
    };

    const make_world = (config) => {
        const world = { ...config };
        world.rock_points = rock_vertices.map(([x, y]) => ({
            x: config.rock.x + x * config.rock.width,
            y: config.floor + y * config.rock.height,
        }));
        const outline = world.rock_points.slice(0, rock_outline_size);

        // Signed distance to the rock, negative inside
        world.rock_distance = (p) => {
            let d = Infinity, inside = false;
            for (let i = 0, j = outline.length - 1; i < outline.length; j = i++) {
                const a = outline[i], b = outline[j];
                d = Math.min(d, segment_distance(p, a, b));
                if ((a.y > p.y) !== (b.y > p.y) && p.x < (b.x - a.x) * (p.y - a.y) / (b.y - a.y) + a.x) inside = !inside;
            }
            return inside ? -d : d;
        };

        const is_free = (a, b) => outline.every((c, i) =>
            segments_distance(a, b, c, outline[(i + 1) % outline.length]) >= config.radius);

        // Length of the shortest way to the goal, going over the rock if it is in the way
        const center = { x: config.rock.x, y: config.floor - config.rock.height * .5 };
        const corners = outline.slice(1, -1).map(p => {
            const d = dist(p, center), r = config.radius * 1.35;
            return { x: p.x + (p.x - center.x) / d * r, y: p.y + (p.y - center.y) / d * r };
        });
        const nodes = [...corners, config.goal];
        const to_go = nodes.map((_, i) => i === nodes.length - 1 ? 0 : Infinity);
        for (let pass = 0; pass < nodes.length; pass++) {
            nodes.forEach((a, i) => nodes.forEach((b, j) => {
                const length = dist(a, b) + to_go[j];
                if (length < to_go[i] && is_free(a, b)) to_go[i] = length;
            }));
        }
        world.distance_to_go = (p) => {
            let best = Infinity;
            nodes.forEach((node, i) => {
                const length = dist(p, node) + to_go[i];
                if (length < best && is_free(p, node)) best = length;
            });
            return best === Infinity ? dist(p, config.goal) + 2000 : best;
        };

        return world;
    };

    /*********************************************
     * Model Predictive Control
     *********************************************/

    const DS = 14;            // distance between two points of a trajectory
    const POINTS = 42;        // horizon
    const APPLIED = 8;        // points of the plan really executed before planning again
    const TURNS = [-1, -.72, -.46, -.22, 0, .22, .46, .72, 1];

    // The fish is only known once seen; its motion is then extrapolated
    const fish_at = (world, s) => world.fish && { x: world.fish.x - world.fish.speed * s, y: world.fish.y };

    const make_plan = (world, start, travelled) => {
        const fish_now = fish_at(world, travelled);
        const sees_fish = fish_now && dist(fish_now, start) < world.fish.seen_at;
        const max_turn = world.max_turn;
        const candidates = [];

        for (const first of TURNS) {
            for (const second of TURNS) {
                const points = [start];
                let { x, y, heading } = start;
                let hit = false, arrived = false, closeness = 0;

                for (let i = 1; i <= POINTS && !hit && !arrived; i++) {
                    heading += (i <= POINTS / 2 ? first : second) * max_turn * DS;
                    x += Math.cos(heading) * DS;
                    y += Math.sin(heading) * DS;
                    const p = { x, y, heading };
                    points.push(p);

                    let clearance = Math.min(
                        world.rock_distance(p), world.floor - y, y + world.radius * .4, world.width - x) - world.radius;
                    if (sees_fish) {
                        const fish = fish_at(world, travelled + i * DS);
                        clearance = Math.min(clearance, dist(p, fish) - world.fish.radius - world.radius);
                    }
                    hit = clearance < 0;
                    arrived = dist(p, world.goal) < DS * 1.2;
                    closeness += Math.max(0, 1 - clearance / 35);
                }

                const end = points[points.length - 1];
                const cost = hit ? Infinity
                    : points.length * DS + (arrived ? 0 : world.distance_to_go(end))
                    + 25 * first * first + 12 * (second - first) * (second - first) + 6 * closeness;
                candidates.push({ points, hit, cost });
            }
        }

        const best = candidates.reduce((a, b) =>
            b.cost < a.cost || (a.hit && b.hit && b.points.length > a.points.length) ? b : a);
        return { candidates, best };
    };

    const simulate = (world) => {
        const steps = [];
        let state = world.start, travelled = 0;
        while (steps.length < 40) {
            const { candidates, best } = make_plan(world, state, travelled);
            const applied = Math.min(APPLIED, best.points.length - 1);
            steps.push({ candidates, best, applied, travelled, from: state });
            state = best.points[applied];
            travelled += applied * DS;
            if (dist(state, world.goal) < DS * 1.5) break;
        }
        return steps;
    };

    const along = (points, index) => {
        const i = clamp(Math.floor(index), 0, points.length - 1), j = Math.min(i + 1, points.length - 1);
        const t = clamp(index - i), a = points[i], b = points[j];
        return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, heading: a.heading + (b.heading - a.heading) * t };
    };

    // Catmull-Rom, between the second and the third of four points
    const spline = ([a, b, c, d], v) => {
        const at = (key) => b[key] + .5 * v * (c[key] - a[key]
            + v * (2 * a[key] - 5 * b[key] + 4 * c[key] - d[key] + v * (3 * (b[key] - c[key]) + d[key] - a[key])));
        return { x: at('x'), y: at('y') };
    };

    /*********************************************
     * Drawing
     *********************************************/

    const draw_background = (ctx, world) => {
        const { left = 0, top = 0, width, height, floor, surface = top } = world;
        const water = ctx.createLinearGradient(0, 0, 0, height);
        water.addColorStop(0, '#c4e0f3');
        water.addColorStop(1, '#86b7de');
        if (surface > top) {
            ctx.fillStyle = '#f3f8fb';
            ctx.fillRect(left, top, width - left, surface - top);
        }
        ctx.fillStyle = water;
        ctx.fillRect(left, surface, width - left, height - surface);

        ctx.fillStyle = '#e6d3a8';
        ctx.beginPath();
        ctx.moveTo(left, height);
        for (let x = left; x <= width; x += 20) {
            ctx.lineTo(x, floor - 8 + 7 * Math.sin(x / 95) + 4 * Math.sin(x / 41));
        }
        ctx.lineTo(width, height);
        ctx.fill();

        for (const [a, b, c, color] of rock_facets) {
            const [p, q, r] = [a, b, c].map(i => world.rock_points[i]);
            ctx.fillStyle = ctx.strokeStyle = color;
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(p.x, p.y);
            ctx.lineTo(q.x, q.y);
            ctx.lineTo(r.x, r.y);
            ctx.closePath();
            ctx.fill();
            ctx.stroke();
        }
    };

    const draw_sprite = (ctx, image, { x, y }, width, angle = 0, alpha = 1) => {
        if (!image.complete || !image.naturalWidth) return;
        const height = width * image.naturalHeight / image.naturalWidth;
        ctx.save();
        ctx.globalAlpha *= alpha;
        ctx.translate(x, y);
        ctx.rotate(angle);
        ctx.drawImage(image, -width / 2, -height / 2, width, height);
        ctx.restore();
    };

    const draw_robot = (ctx, world, pose, now, alpha = 1) => {
        const bob = { x: pose.x, y: pose.y + 3 * Math.sin(now * 2) };
        draw_sprite(ctx, sprites.rov, bob, world.robot_width, clamp(pose.heading * .45, -.4, .4) - .12, alpha);
    };

    const draw_goal = (ctx, world, now, joy = 0) => {
        const { octopus, goal, robot_width } = world;
        const jump = joy * Math.abs(Math.sin(now * 5)) * 28;
        draw_sprite(ctx, sprites.octopus, { x: octopus.x, y: octopus.y - jump }, octopus.width, joy * .08 * Math.sin(now * 5));
        ctx.save();
        ctx.lineWidth = 5;
        ctx.strokeStyle = joy ? colors.best : '#ffffff';
        ctx.setLineDash(joy ? [] : [16, 12]);
        ctx.lineDashOffset = -now * 14;
        ctx.beginPath();
        ctx.arc(goal.x, goal.y, robot_width * .64, 0, 2 * Math.PI);
        ctx.stroke();
        ctx.restore();
    };

    const trace = (ctx, points, from, to) => {
        const a = along(points, from), b = along(points, to);
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        for (let i = Math.floor(from) + 1; i < to; i++) ctx.lineTo(points[i].x, points[i].y);
        ctx.lineTo(b.x, b.y);
    };

    const draw_path = (ctx, points, { from = 0, to = points.length - 1, color, width, alpha = 1, dash = [], halo = 0 }) => {
        if (alpha <= 0 || to <= from) return;
        ctx.save();
        ctx.globalAlpha *= alpha;
        ctx.lineJoin = ctx.lineCap = 'round';
        ctx.setLineDash(dash);
        trace(ctx, points, from, to);
        if (halo) {
            ctx.strokeStyle = '#ffffff';
            ctx.lineWidth = width + halo;
            ctx.stroke();
        }
        ctx.strokeStyle = color;
        ctx.lineWidth = width;
        ctx.stroke();
        ctx.restore();
    };

    const draw_cross = (ctx, { x, y }, size, alpha = 1) => {
        ctx.save();
        ctx.globalAlpha *= alpha;
        ctx.lineCap = 'round';
        ctx.strokeStyle = colors.bad;
        ctx.lineWidth = size * .45;
        ctx.beginPath();
        ctx.moveTo(x - size, y - size); ctx.lineTo(x + size, y + size);
        ctx.moveTo(x + size, y - size); ctx.lineTo(x - size, y + size);
        ctx.stroke();
        ctx.restore();
    };

    const draw_trail = (ctx, points) => {
        ctx.save();
        ctx.fillStyle = colors.trail;
        points.forEach((p, i) => {
            if (i % 2) return;
            ctx.beginPath();
            ctx.arc(p.x, p.y, 4, 0, 2 * Math.PI);
            ctx.fill();
        });
        ctx.restore();
    };

    // simulated: 0 to 1, the futures unfold. choose: 0 to 1, collisions are crossed out and the best one stands out
    const draw_futures = (ctx, step, { simulated, choose, alpha = 1 }) => {
        const reject = ease(choose * 2), select = ease(choose * 2 - 1);
        const length = ease(simulated) * POINTS;
        for (const { points, hit } of step.candidates) {
            const to = Math.min(length, points.length - 1);
            draw_path(ctx, points, { to, color: colors.future, width: 3, alpha: alpha * .42 * (hit ? 1 - reject : 1 - .65 * select) });
            if (hit) draw_path(ctx, points, { to, color: colors.bad, width: 3, alpha: alpha * reject * (.6 - .3 * select) });
        }
        if (reject > 0) {
            for (const { points, hit } of step.candidates) {
                if (hit) draw_cross(ctx, points[points.length - 1], 9, alpha * reject * (1 - .45 * select));
            }
        }
        if (select > 0) {
            draw_path(ctx, step.best.points, { color: colors.best, width: 11, halo: 8, alpha: alpha * select });
        }
    };

    // What is left of the plan once its beginning has been executed
    const draw_remaining_plan = (ctx, points, from, alpha = 1) =>
        draw_path(ctx, points, { from, color: colors.best, width: 9, alpha, dash: [4, 22] });

    /*********************************************
     * Slide: React / Anticipate
     *********************************************/

    const make_why_scene = (section) => {
        const world = make_world({
            width: 900, height: 600, floor: 540, radius: 44, robot_width: 120, max_turn: .0052,
            start: { x: 100, y: 400, heading: 0 }, goal: { x: 660, y: 400 },
            octopus: { x: 800, y: 455, width: 170 }, rock: { x: 395, width: 270, height: 310 },
        });
        const contexts = [...section.querySelectorAll('canvas')].map(canvas => make_context(canvas, world));
        const steps = simulate(world);
        const path = [world.start, ...steps.flatMap(s => s.best.points.slice(1, s.applied + 1))];

        // Straight to the goal, until the rock
        const contact = (() => {
            const p = { ...world.start };
            while (world.rock_distance(p) > world.radius && p.x < world.goal.x) p.x += 1;
            return p.x - world.start.x;
        })();
        const speed = 170, bump_period = 1.1, bumps = 3;

        const draw_react = (ctx, t, now, playing) => {
            const impact = contact / speed, duration = impact + bumps * bump_period;
            const local = playing ? t % (duration + 1.2) : 0;
            const since = local - impact;
            let travelled = Math.min(local * speed, contact);
            if (since > 0 && since < bumps * bump_period) {
                travelled -= 50 * Math.sin(Math.PI * (since % bump_period) / bump_period);
            }
            const pose = { x: world.start.x + travelled, y: world.start.y, heading: 0 };
            draw_background(ctx, world);
            draw_goal(ctx, world, now);
            if (playing) {
                draw_path(ctx, [pose, { ...pose, x: pose.x + world.robot_width * .5 + 55 }],
                    { color: colors.bad, width: 9, dash: [4, 22], alpha: since > 0 ? 0 : 1 });
            }
            draw_robot(ctx, world, pose, now);
            if (since > 0) {
                const flash = since < bumps * bump_period ? 1 - (since % bump_period) / bump_period : 0;
                draw_cross(ctx, { x: world.start.x + contact + world.radius + 12, y: world.start.y - 8 }, 24 + 14 * flash);
            }
        };

        const draw_anticipate = (ctx, t, now, playing) => {
            const travel = (path.length - 1) * DS / speed;
            const local = playing ? t % (travel + 2.4) : 0;
            const index = Math.min(local * speed / DS, path.length - 1);
            const k = Math.min(Math.floor(index / APPLIED), steps.length - 1);
            const done = playing && local > travel;
            draw_background(ctx, world);
            draw_goal(ctx, world, now, done ? 1 : 0);
            if (playing) {
                draw_trail(ctx, path.slice(0, Math.floor(index)));
                if (!done) draw_remaining_plan(ctx, steps[k].best.points, index - k * APPLIED);
            }
            draw_robot(ctx, world, along(path, index), now);
        };

        // React restarts when Anticipate appears, so that both leave together
        return {
            section,
            draw: (stage, t, now) => {
                draw_react(contexts[0], t, now, stage >= 1);
                draw_anticipate(contexts[1], t, now, stage >= 2);
            },
        };
    };

    /*********************************************
     * Slide: Simulate, Choose, Act, Repeat
     *********************************************/

    const make_loop_scene = (section) => {
        const world = make_world({
            width: 1840, height: 620, floor: 560, radius: 56, robot_width: 150, max_turn: .0042,
            start: { x: 150, y: 400, heading: 0 }, goal: { x: 1460, y: 400 },
            octopus: { x: 1680, y: 460, width: 240 }, rock: { x: 760, width: 390, height: 350 },
            fish: { x: 2140, y: 270, speed: .9, radius: 62, seen_at: 560 },
        });
        const ctx = make_context(section.querySelector('canvas'), world);
        const labels = [...section.querySelectorAll('.mpc-step')];
        const steps = simulate(world);
        const trail_until = (k) => steps.slice(0, k).flatMap(s => s.best.points.slice(0, s.applied));

        const set_active = (index) => labels.forEach((label, i) => label.classList.toggle('active', i === index));

        // Thinking starts slow enough to be followed, then speeds up
        const thinking = (k) => Math.max(.22, 1.9 * Math.pow(.58, k));
        const ACTING = .62, CELEBRATION = 3.2;
        const run_length = (first) => steps.slice(first).reduce((sum, _, i) => sum + thinking(i + first) + ACTING, 0);
        const first_run = run_length(1) + CELEBRATION, next_run = run_length(0) + CELEBRATION;

        const draw_fish = (travelled, now) => {
            const fish = fish_at(world, travelled);
            draw_sprite(ctx, sprites.fish, { x: fish.x, y: fish.y + 4 * Math.sin(now * 3) }, 170, .05 * Math.sin(now * 6));
        };

        const draw_step = (k, { simulated = 0, choose = 0, act = 0, joy = 0 }, now) => {
            const step = steps[k], index = act * step.applied;
            draw_background(ctx, world);
            draw_goal(ctx, world, now, joy);
            draw_trail(ctx, [...trail_until(k), ...step.best.points.slice(0, Math.floor(index))]);
            draw_fish(step.travelled + index * DS, now);
            if (simulated > 0 && act < 1) draw_futures(ctx, step, { simulated, choose, alpha: 1 - ease(act * 3) });
            if (act > 0 && !joy) draw_remaining_plan(ctx, step.best.points, index, ease(act * 3));
            draw_robot(ctx, world, along(step.best.points, index), now);
        };

        const draw_run = (t, now) => {
            const first = t < first_run ? 1 : 0;
            let local = first ? t : (t - first_run) % next_run;
            for (let k = first; k < steps.length; k++) {
                const think = thinking(k);
                if (local < think) {
                    const progress = local / think;
                    if (think > .6) set_active(progress < .55 ? 0 : 1); else set_active(3);
                    draw_step(k, { simulated: progress / .5, choose: (progress - .5) / .45 }, now);
                    return;
                }
                local -= think;
                if (local < ACTING) {
                    set_active(think > .6 ? 2 : 3);
                    draw_step(k, { simulated: 1, choose: 1, act: Math.max(local / ACTING, .001) }, now);
                    return;
                }
                local -= ACTING;
            }
            set_active(3);
            draw_step(steps.length - 1, { act: 1, joy: 1 }, now);
        };

        return {
            section,
            draw: (stage, t, now) => {
                if (stage >= 4) { draw_run(t, now); return; }
                set_active(stage - 1);
                if (stage === 0) draw_step(0, {}, now);
                if (stage === 1) draw_step(0, { simulated: t / 2 }, now);
                if (stage === 2) draw_step(0, { simulated: 1, choose: t / 2 }, now);
                if (stage === 3) draw_step(0, { simulated: 1, choose: 1, act: ease(t / 1.4) }, now);
            },
        };
    };

    /*********************************************
     * Robot chain
     *
     * Bodies: 0 is the leader, then the followers, the last one is the boat.
     * Link i is the cable between bodies i and i + 1.
     *********************************************/

    const CHAIN = {
        bodies: 4, boat: 3,
        cable: 430,             // length of each cable
        spacing: [300, 300, 240],
        altitude: [0, 190, 60], // where the followers would rather be
        min_gap: 190,           // horizontally, between two neighbours
        max_stretch: .93,       // distance between two neighbours, as a fraction of the cable
        cable_clearance: 40,
        robot_clearance: 95,
        max_speed: 300,
        leader_speed: 175,
    };
    const DT = .3;              // control period, in seconds
    const HORIZON = 9;          // number of control periods

    // Shape of a cable of given length hanging between two points, as a function of the abscissa
    const hang = (a, b, length) => {
        const [l, r] = a.x < b.x ? [a, b] : [b, a];
        const h = Math.max(r.x - l.x, 6), up = l.y - r.y;
        if (Math.hypot(h, up) >= length * .999) return { l, h, y: (x) => l.y - up * x / h, lowest: up > 0 ? 0 : h };
        const ratio = Math.sqrt(length * length - up * up) / h;
        let z = ratio < 3 ? Math.sqrt(6 * (ratio - 1)) : Math.log(2 * ratio) + Math.log(Math.log(2 * ratio));
        for (let i = 0; i < 6; i++) z -= (Math.sinh(z) - ratio * z) / (Math.cosh(z) - ratio);
        const scale = h / (2 * z), x0 = h / 2 - scale * Math.atanh(up / length), c0 = Math.cosh(x0 / scale);
        return { l, h, y: (x) => l.y - scale * (Math.cosh((x - x0) / scale) - c0), lowest: clamp(x0, 0, h) };
    };

    // Highest point of the seabed around each abscissa
    const make_ground = (world, reach) => {
        const outline = world.rock_points.slice(0, rock_outline_size), STEP = 10;
        const height_at = (x) => {
            let y = world.floor - 8;
            for (let i = 0; i < outline.length - 1; i++) {
                const a = outline[i], b = outline[i + 1];
                if (x >= a.x && x <= b.x) y = Math.min(y, a.y + (b.y - a.y) * (x - a.x) / (b.x - a.x));
            }
            return y;
        };
        const table = [];
        for (let x = world.left; x <= world.width; x += STEP) {
            let y = Infinity;
            for (let d = -reach; d <= reach; d += STEP) y = Math.min(y, height_at(x + d));
            table.push(y);
        }
        return (x) => table[clamp(Math.round((x - world.left) / STEP), 0, table.length - 1)];
    };

    const link_state = (front, back, ground) => {
        const shape = hang(front, back, CHAIN.cable);
        let clearance = Infinity;
        for (let i = 0; i <= 10; i++) {
            const x = i < 10 ? shape.h * (i + .5) / 10 : shape.lowest;
            clearance = Math.min(clearance, ground(shape.l.x + x) - shape.y(x));
        }
        return { clearance, gap: front.x - back.x, stretch: dist(front, back) / CHAIN.cable };
    };

    const make_chain_controller = (world, start, reference) => {
        const ground = make_ground(world, 30);
        const inputs = 2 * CHAIN.boat + 1; // the boat only moves horizontally
        const sq = (v) => v * v;
        const excess = (v) => v > 0 ? sq(v / 10) : 0;

        const advance = (bodies, u) => bodies.map((p, i) => ({
            x: p.x + u[2 * i] * DT, y: i === CHAIN.boat ? p.y : p.y + u[2 * i + 1] * DT,
        }));

        const stage_cost = (bodies, u, previous, time) => {
            const target = reference(time);
            let cost = 6 * (sq((bodies[0].x - target.x) / 100) + sq((bodies[0].y - target.y) / 100));
            for (let j = 0; j < inputs; j++) cost += .3 * sq((u[j] - previous[j]) / 100) + .01 * sq(u[j] / 100);
            for (let i = 0; i < CHAIN.bodies; i++) {
                cost += 4 * excess(Math.hypot(u[2 * i], i === CHAIN.boat ? 0 : u[2 * i + 1]) - CHAIN.max_speed);
                if (i < CHAIN.boat) {
                    cost += 4 * excess(bodies[i].y + CHAIN.robot_clearance - ground(bodies[i].x));
                    cost += 4 * excess(world.surface + 70 - bodies[i].y);
                    if (i > 0) cost += .15 * sq((bodies[i].y - CHAIN.altitude[i]) / 100);
                }
                if (i === 0) continue;
                const { clearance, gap, stretch } = link_state(bodies[i - 1], bodies[i], ground);
                cost += .4 * sq((gap - CHAIN.spacing[i - 1]) / 100);
                cost += 4 * (excess(CHAIN.cable_clearance - clearance) + excess(CHAIN.min_gap - gap)
                    + excess((stretch - CHAIN.max_stretch) * CHAIN.cable));
            }
            return cost;
        };

        // Coordinate search over the input sequence, starting from the previous plan
        const plan = (bodies, guess, previous, time) => {
            const u = guess.map(v => [...v]);
            const roll = (from, states, costs) => {
                let total = 0;
                for (let k = 0; k < HORIZON; k++) {
                    if (k >= from) {
                        states[k + 1] = advance(states[k], u[k]);
                        costs[k] = stage_cost(states[k + 1], u[k], k ? u[k - 1] : previous, time + (k + 1) * DT);
                    }
                    total += costs[k];
                }
                return total;
            };
            let states = [bodies], costs = [], best = roll(0, states, costs);
            for (const step of [60, 60, 25, 25, 10, 10, 4]) {
                for (let k = 0; k < HORIZON; k++) {
                    for (let j = 0; j < inputs; j++) {
                        for (const direction of [1, -1]) {
                            const before = u[k][j];
                            u[k][j] = before + direction * step;
                            const s = states.slice(), c = costs.slice(), total = roll(k, s, c);
                            if (total < best) { best = total; states = s; costs = c; break; }
                            u[k][j] = before;
                        }
                    }
                }
            }
            return { u, states };
        };

        // Plans are computed when they are needed, then kept for the next time the animation loops
        const plans = [];
        return (k) => {
            while (plans.length <= k) {
                const last = plans[plans.length - 1];
                const idle = () => new Array(inputs).fill(0);
                plans.push(last
                    ? plan(last.states[1], [...last.u.slice(1), last.u[HORIZON - 1]], last.u[0], plans.length * DT)
                    : plan(start, Array.from({ length: HORIZON }, idle), idle(), 0));
            }
            return plans[k];
        };
    };

    /*********************************************
     * Slide: from one robot to the whole chain
     *********************************************/

    const make_chain_scene = (section) => {
        const world = make_world({
            left: -860, top: -290, width: 1840, height: 620, floor: 560, surface: -100, radius: 56, robot_width: 150,
            goal: { x: 1460, y: 400 }, octopus: { x: 1680, y: 460, width: 240 }, rock: { x: 760, width: 390, height: 350 },
        });
        // Starts framed like the previous slide, then steps back
        const close_view = { x: 0, y: 0, width: 1840 }, wide_view = { x: world.left, y: world.top, width: world.width - world.left };
        const ctx = make_context(section.querySelector('canvas'), { width: 1840, height: 620 });
        const labels = [...section.querySelectorAll('.mpc-step')];
        const seabed = make_ground(world, 0);

        const start = [{ x: 150, y: 400 }, { x: -150, y: 270 }, { x: -440, y: 120 }, { x: -670, y: world.surface }];
        const moved = (offsets) => start.map((p, i) => ({ x: p.x + (offsets[i]?.[0] || 0), y: p.y + (offsets[i]?.[1] || 0) }));
        const mix = (a, b, v) => a.map((p, i) => ({ x: p.x + (b[i].x - p.x) * v, y: p.y + (b[i].y - p.y) * v }));

        // Each rule, shown by breaking it
        const mistakes = [
            { pose: moved([[0, 75], [10, 110], [0, 60]]), broken: (link) => link.clearance < 3, mark: 'lowest' },
            { pose: moved([[0, 0], [0, 0], [180, 110], [170, 0]]), broken: (link) => link.gap < 150, mark: 'robots' },
            { pose: moved([[110, 0], [-20, 0], [0, 0], [0, 0]]), broken: (link) => link.stretch > .985, mark: 'middle' },
        ];

        const reference = (() => {
            const via = [[150, 400], [390, 335], [580, 180], [760, 105], [940, 165], [1160, 320], [1460, 400]].map(([x, y]) => ({ x, y }));
            const points = [];
            for (let i = 0; i < via.length - 1; i++) {
                const p = [via[Math.max(i - 1, 0)], via[i], via[i + 1], via[Math.min(i + 2, via.length - 1)]];
                for (let v = 0; v < 1; v += .02) points.push(spline(p, v));
            }
            points.push(via[via.length - 1]);
            const lengths = [0];
            for (let i = 1; i < points.length; i++) lengths.push(lengths[i - 1] + dist(points[i], points[i - 1]));
            const at = (time) => {
                const travelled = time * CHAIN.leader_speed;
                const i = lengths.findIndex(l => l >= travelled);
                return i < 0 ? points[points.length - 1] : points[i];
            };
            return { at, duration: lengths[lengths.length - 1] / CHAIN.leader_speed };
        })();
        const plan_at = make_chain_controller(world, start, reference.at);
        const arrival = reference.duration + .6, run_length = arrival + 4;

        const draw_cable = (front, back, color) => {
            const shape = hang(front, back, CHAIN.cable), points = [];
            for (let i = 0; i <= 40; i++) {
                const x = shape.l.x + shape.h * i / 40;
                points.push({ x, y: Math.min(shape.y(shape.h * i / 40), seabed(x) - 3) });
            }
            draw_path(ctx, points, { color, width: 9 });
        };

        const draw_boat = ({ x, y }, now) => {
            const width = 190, height = width * 630 / 520;
            draw_sprite(ctx, sprites.boat, { x: x + width * .46, y: y - height * .27 + 3 * Math.sin(now * 1.6) }, width, .015 * Math.sin(now * 1.3));
        };

        const draw_chain = (bodies, { zoom = 1, joy = 0, mistake = null, plan = null, from = 0, headings = [] }, now) => {
            const [x, y, width] = ['x', 'y', 'width'].map(key => close_view[key] + (wide_view[key] - close_view[key]) * zoom);
            ctx.save();
            ctx.scale(1840 / width, 1840 / width);
            ctx.translate(-x, -y);
            draw_background(ctx, world);
            draw_goal(ctx, world, now, joy);

            const crosses = [];
            for (let i = 0; i < CHAIN.boat; i++) {
                const front = bodies[i], back = bodies[i + 1];
                const broken = mistake && mistake.broken(link_state(front, back, seabed));
                draw_cable(front, back, broken ? colors.bad : colors.cable);
                if (!broken) continue;
                const shape = hang(front, back, CHAIN.cable);
                const at = mistake.mark === 'lowest' ? shape.lowest : shape.h / 2;
                crosses.push({ x: shape.l.x + at, y: mistake.mark === 'robots' ? (front.y + back.y) / 2 : Math.min(shape.y(at), seabed(shape.l.x + at)) });
            }
            if (plan) {
                for (let i = 0; i < CHAIN.boat; i++) {
                    draw_path(ctx, plan.states.map(s => s[i]), { from, color: colors.best, width: 12, dash: [2, 26] });
                }
            }
            draw_boat(bodies[CHAIN.boat], now);
            for (let i = CHAIN.boat - 1; i >= 0; i--) draw_robot(ctx, world, { ...bodies[i], heading: headings[i] || 0 }, now + i);
            crosses.forEach(cross => draw_cross(ctx, cross, 30));
            ctx.restore();
        };

        const draw_mistake = (mistake, t, now) => {
            const MOVE = 1, HOLD = 1.8, REST = .8;
            const local = (t + REST * .6) % (2 * MOVE + HOLD + REST) - REST;
            const amount = ease(local / MOVE) * (1 - ease((local - MOVE - HOLD) / MOVE));
            draw_chain(mix(start, mistake.pose, amount), { mistake }, now);
        };

        const draw_run = (t, now) => {
            const local = t % run_length, k = Math.floor(local / DT), v = local / DT - k;
            const state = (n) => n < 0 ? start : plan_at(n).states[0];
            const around = [state(k - 1), state(k), state(k + 1), state(k + 2)];
            const bodies = start.map((_, i) => spline(around.map(s => s[i]), v));
            const headings = start.map((_, i) => Math.atan2(around[2][i].y - around[1][i].y, 60));
            const arrived = local > arrival;
            draw_chain(bodies, { plan: arrived ? null : plan_at(k), from: v, headings, joy: arrived ? 1 : 0 }, now);
        };

        return {
            section,
            draw: (stage, t, now) => {
                labels.forEach((label, i) => label.classList.toggle('active', i === stage - 1));
                if (stage === 0) draw_chain(start, { zoom: ease((t - .7) / 2.2) }, now);
                else if (stage <= mistakes.length) draw_mistake(mistakes[stage - 1], t, now);
                else draw_run(t, now);
            },
        };
    };

    /*********************************************
     * Slides
     *********************************************/

    const make_context = (canvas, { width, height }) => {
        canvas.width = width * RESOLUTION;
        canvas.height = height * RESOLUTION;
        const ctx = canvas.getContext('2d');
        ctx.scale(RESOLUTION, RESOLUTION);
        return ctx;
    };

    const builders = { why: make_why_scene, loop: make_loop_scene, chain: make_chain_scene };
    const scenes = [...document.querySelectorAll('section[data-mpc]')].map(section => builders[section.dataset.mpc](section));

    const stage_of = (scene) => scene.section.querySelectorAll('.fragment.visible').length;
    const seconds = () => performance.now() / 1000;

    let current = null, stage = 0, since = 0, frame = null;

    const tick = () => {
        const now = seconds();
        current.draw(stage, now - since, now);
        frame = requestAnimationFrame(tick);
    };

    const sync = () => {
        const scene = scenes.find(s => s.section === Reveal.getCurrentSlide()) || null;
        const next_stage = scene ? stage_of(scene) : 0;
        if (scene === current && next_stage === stage) return;
        current = scene;
        stage = next_stage;
        since = seconds();
        cancelAnimationFrame(frame);
        if (current) tick();
    };

    ['ready', 'slidechanged', 'fragmentshown', 'fragmenthidden'].forEach(event => Reveal.on(event, sync));

    // First picture, for the overview and the slide transitions
    Promise.allSettled(Object.values(sprites).map(image => image.decode()))
        .then(() => scenes.forEach(scene => { if (scene !== current) scene.draw(stage_of(scene), 0, 0); }));

})();
