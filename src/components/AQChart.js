import React, { useRef, useEffect } from 'react';
import * as d3 from 'd3';

export default function AQChart({ hourly, width = 760, height = 220 }) {
  const containerRef = useRef(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    d3.select(container).selectAll('*').remove();
    const svg = d3.select(container).append('svg').attr('viewBox', `0 0 ${width} ${height}`).attr('width','100%').attr('height', height);
    const margin = { top: 14, right: 20, bottom: 28, left: 44 };
    const w = width - margin.left - margin.right;
    const h = height - margin.top - margin.bottom;

    if (!hourly || !hourly.time) {
      svg.append('text').attr('x', 20).attr('y', 20).text('No AQ data');
      return;
    }

    const times = hourly.time.map(t => new Date(t));
    const pm = hourly.pm2_5 || [];
    const data = times.map((t, i) => ({ time: t, pm: pm[i] }));

    const x = d3.scaleTime().domain(d3.extent(data, d => d.time)).range([0, w]);
    const y = d3.scaleLinear().domain([0, d3.max(data, d => d.pm) || 50]).nice().range([h, 0]);

    const g = svg.append('g').attr('transform', `translate(${margin.left},${margin.top})`);
    const xAxis = d3.axisBottom(x).ticks(6).tickFormat(d3.timeFormat('%m-%d %H:%M'));
    const yAxis = d3.axisLeft(y).ticks(5);
    g.append('g').attr('transform', `translate(0,${h})`).call(xAxis).selectAll('text').attr('transform','rotate(-35)').style('text-anchor','end').style('font-size',10);
    g.append('g').call(yAxis);

    const line = d3.line().x(d => x(d.time)).y(d => y(d.pm)).defined(d => d.pm !== undefined && d.pm !== null);
    g.append('path').datum(data).attr('fill','none').attr('stroke','#c62828').attr('stroke-width',2).attr('d', line);

    // points
    g.selectAll('.dot').data(data.filter(line.defined())).enter().append('circle').attr('class','dot').attr('cx', d => x(d.time)).attr('cy', d => y(d.pm)).attr('r', 3).attr('fill','#c62828');

    // labels
    svg.append('text').attr('x', margin.left + 6).attr('y', 12).style('font-size',12).text('PM2.5 (µg/m³)');

  }, [hourly, width, height]);

  return <div ref={containerRef} className="aq-chart" style={{width:'100%'}} />;
}
